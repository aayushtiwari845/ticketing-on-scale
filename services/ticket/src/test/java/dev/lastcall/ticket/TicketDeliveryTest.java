package dev.lastcall.ticket;

import static org.assertj.core.api.Assertions.assertThat;

import com.rabbitmq.client.AMQP;
import com.rabbitmq.client.Channel;
import io.micrometer.core.instrument.MeterRegistry;
import java.security.KeyPairGenerator;
import java.nio.file.Files;
import java.time.OffsetDateTime;
import java.util.Base64;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.amqp.core.Message;
import org.springframework.amqp.core.MessageProperties;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.wait.strategy.Wait;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;
import tools.jackson.databind.json.JsonMapper;

@Testcontainers
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
    properties = "spring.rabbitmq.listener.simple.auto-startup=false")
class TicketDeliveryTest {
    @Container
    static PostgreSQLContainer postgres = new PostgreSQLContainer("postgres:17.7-alpine");
    @Container
    static GenericContainer<?> broker = new GenericContainer<>("rabbitmq:4.2.9-management-alpine")
        .withExposedPorts(5672).waitingFor(Wait.forListeningPort());

    @DynamicPropertySource
    static void config(DynamicPropertyRegistry reg) throws Exception {
        var keys = KeyPairGenerator.getInstance("RSA");
        keys.initialize(2048);
        var pem = Files.createTempFile("lastcall-test-", ".pem");
        pem.toFile().deleteOnExit();
        Files.writeString(pem, "-----BEGIN PUBLIC KEY-----\n"
            + Base64.getMimeEncoder().encodeToString(keys.generateKeyPair().getPublic().getEncoded())
            + "\n-----END PUBLIC KEY-----\n");
        reg.add("spring.security.oauth2.resourceserver.jwt.public-key-location", () -> pem.toUri().toString());
        reg.add("spring.rabbitmq.host", broker::getHost);
        reg.add("spring.rabbitmq.port", () -> broker.getMappedPort(5672));
        reg.add("spring.rabbitmq.username", () -> "guest");
        reg.add("spring.rabbitmq.password", () -> "guest");
        reg.add("spring.datasource.url", postgres::getJdbcUrl);
        reg.add("spring.datasource.username", postgres::getUsername);
        reg.add("spring.datasource.password", postgres::getPassword);
    }

    @Autowired TicketStore store;
    @Autowired TicketConsumer consumer;
    @Autowired org.springframework.amqp.rabbit.core.RabbitAdmin admin;
    @Autowired JdbcClient db;
    @Autowired JsonMapper json;

    @Test
    void channelFailureAfterCommitRedeliversWithoutDuplicateTicket() throws Exception {
        admin.initialize();
        var event = new TicketStore.Confirmed("BookingConfirmed.v1", UUID.randomUUID(), UUID.randomUUID(),
            UUID.randomUUID(), "FLOOR-R01-C01", "demo-alex", OffsetDateTime.now().minusSeconds(1), "test");
        var bytes = json.writeValueAsBytes(event);
        var client = new com.rabbitmq.client.ConnectionFactory();
        client.setHost(broker.getHost());
        client.setPort(broker.getMappedPort(5672));
        try (var connection = client.newConnection()) {
            try (var channel = connection.createChannel()) {
                channel.confirmSelect();
                channel.basicPublish(TicketTopology.EXCHANGE, TicketTopology.ROUTE,
                    new AMQP.BasicProperties.Builder().deliveryMode(2).build(), bytes);
                channel.waitForConfirmsOrDie(5000);
                var delivery = take(channel, TicketTopology.QUEUE);
                store.issue(json.readValue(delivery.getBody(), TicketStore.Confirmed.class));
                // Closing with the delivery still unacknowledged simulates failure after commit.
            }
            try (var channel = connection.createChannel()) {
                var redelivery = take(channel, TicketTopology.QUEUE);
                assertThat(redelivery.getEnvelope().isRedeliver()).isTrue();
                consume(redelivery, channel);
                channel.basicPublish(TicketTopology.EXCHANGE, TicketTopology.ROUTE, null, bytes);
                consume(take(channel, TicketTopology.QUEUE), channel);
                channel.basicPublish(TicketTopology.EXCHANGE, TicketTopology.ROUTE, null, "bad".getBytes());
                consume(take(channel, TicketTopology.QUEUE), channel);
                var deadLetter = take(channel, TicketTopology.DEAD);
                assertThat(deadLetter.getBody()).asString().isEqualTo("bad");
                channel.basicAck(deadLetter.getEnvelope().getDeliveryTag(), false);
            }
        }
        assertThat(db.sql("SELECT count(*) FROM inbox WHERE event_id=?").param(event.eventId()).query(Long.class).single()).isOne();
        assertThat(db.sql("SELECT owner FROM tickets WHERE booking_id=?").param(event.bookingId()).query(String.class).single())
            .isEqualTo("demo-alex");
    }

    private com.rabbitmq.client.GetResponse take(Channel channel, String queue) throws Exception {
        for (int i = 0; i < 100; i++) {
            var result = channel.basicGet(queue, false);
            if (result != null) return result;
            Thread.sleep(50);
        }
        throw new AssertionError("No delivery in " + queue);
    }

    private void consume(com.rabbitmq.client.GetResponse delivery, Channel channel) throws Exception {
        var properties = new MessageProperties();
        properties.setDeliveryTag(delivery.getEnvelope().getDeliveryTag());
        consumer.receive(new Message(delivery.getBody(), properties), channel);
    }
}
