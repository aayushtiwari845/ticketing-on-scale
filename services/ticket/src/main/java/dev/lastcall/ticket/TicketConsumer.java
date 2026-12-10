package dev.lastcall.ticket;

import com.rabbitmq.client.Channel;
import java.io.IOException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.amqp.core.Message;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

@Component
class TicketConsumer {
    private static final Logger log = LoggerFactory.getLogger(TicketConsumer.class);
    private final TicketStore store;
    private final JsonMapper json;

    TicketConsumer(TicketStore store, JsonMapper json) {
        this.store = store;
        this.json = json;
    }

    @RabbitListener(queues = TicketTopology.QUEUE)
    void receive(Message message, Channel channel) throws IOException {
        long delivery = message.getMessageProperties().getDeliveryTag();
        TicketStore.Confirmed event;
        try {
            event = json.readValue(message.getBody(), TicketStore.Confirmed.class);
        } catch (RuntimeException invalid) {
            channel.basicReject(delivery, false);
            return;
        }
        if (event == null || !event.valid()) {
            channel.basicReject(delivery, false);
            return;
        }
        try {
            store.issue(event);
        } catch (RuntimeException failure) {
            log.warn("Ticket transaction failed eventId={} reason={}", event.eventId(), failure.getClass().getSimpleName());
            channel.basicNack(delivery, false, true);
            return;
        }
        channel.basicAck(delivery, false);
    }
}
