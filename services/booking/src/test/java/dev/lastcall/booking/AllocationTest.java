package dev.lastcall.booking;

import static org.assertj.core.api.Assertions.assertThat;

import java.security.KeyPairGenerator;
import java.nio.file.Files;
import java.time.Instant;
import java.util.Base64;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.stream.IntStream;
import javax.sql.DataSource;
import org.junit.jupiter.api.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;
import tools.jackson.databind.json.JsonMapper;
import java.net.URI;
import java.net.http.*;
import java.nio.charset.StandardCharsets;
import java.security.Signature;

@Testcontainers
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = "app.outbox.enabled=false")
class AllocationTest {
    @Container
    static PostgreSQLContainer postgres = new PostgreSQLContainer("postgres:17.7-alpine");
    static final java.security.KeyPair KEYS = keys();
    private static final HttpClient HTTP = HttpClient.newHttpClient();

    @DynamicPropertySource
    static void configuration(DynamicPropertyRegistry reg) throws Exception {
        var pem = Files.createTempFile("lastcall-test-", ".pem");
        pem.toFile().deleteOnExit();
        Files.writeString(pem, "-----BEGIN PUBLIC KEY-----\n"
            + Base64.getMimeEncoder().encodeToString(KEYS.getPublic().getEncoded()) + "\n-----END PUBLIC KEY-----\n");
        reg.add("spring.security.oauth2.resourceserver.jwt.public-key-location", () -> pem.toUri().toString());
        reg.add("spring.datasource.url", postgres::getJdbcUrl);
        reg.add("spring.datasource.username", postgres::getUsername);
        reg.add("spring.datasource.password", postgres::getPassword);
    }

    @Autowired Allocation allocation;
    @Autowired JdbcClient db;
    @Autowired JsonMapper json;
    @Autowired DataSource dataSource;
    @LocalServerPort int port;

    final UUID event = UUID.randomUUID();

    @BeforeEach
    void seed() {
        db.sql("INSERT INTO inventory(event_id,seat_id,section,run_id) VALUES (?,'A','FLOOR','test'),(?,'B','FLOOR','test')")
            .params(event, event).update();
    }

    @Test
    void exactlyOneOf100AuthenticatedUsersWinsAndLostReceiptReplays() throws Exception {
        try (var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            var start = new CountDownLatch(1);
            var responses = IntStream.range(0, 100).mapToObj(i -> pool.submit(() -> {
                var jwt = jwt("customer-" + i, "lastcall-api", Instant.now().plusSeconds(600));
                start.await();
                return post("/api/holds", jwt, "same-key-across-users", requestBody("A"));
            })).toList();
            start.countDown();
            int winner = -1;
            UUID hold = null;
            int conflicts = 0;
            for (int i = 0; i < responses.size(); i++) {
                var response = responses.get(i).get(20, TimeUnit.SECONDS);
                if (response.statusCode() == 201) {
                    assertThat(winner).isEqualTo(-1);
                    winner = i;
                    hold = id(response.body());
                } else {
                    assertThat(response.statusCode()).isEqualTo(409);
                    assertThat(json.readTree(response.body()).get("code").asString()).isEqualTo("SEAT_HELD");
                    conflicts++;
                }
            }
            assertThat(conflicts).isEqualTo(99);
            String jwt = jwt("customer-" + winner, "lastcall-api", Instant.now().plusSeconds(600));
            assertThat(post("/api/holds", jwt, "same-key-across-users", requestBody("B")).statusCode()).isEqualTo(409);
            String path = "/api/holds/" + hold + "/confirm";
            var first = HTTP.send(request(path, jwt, "confirm", ""), HttpResponse.BodyHandlers.discarding());
            assertThat(first.statusCode()).isEqualTo(201);
            var replay = post(path, jwt, "confirm", "");
            assertThat(replay.statusCode()).isEqualTo(201);
            var fresh = post(path, jwt, "fresh-key", "");
            assertThat(fresh.statusCode()).isEqualTo(200);
            assertThat(fresh.body()).isEqualTo(replay.body());
            var status = HTTP.send(HttpRequest.newBuilder(URI.create("http://localhost:" + port + "/api/holds/" + hold))
                .header("Authorization", "Bearer " + jwt).GET().build(), HttpResponse.BodyHandlers.ofString());
            assertThat(status.statusCode()).isEqualTo(200);
            assertThat(json.readTree(status.body()).get("state").asString()).isEqualTo("CONFIRMED");
            assertThat(json.readTree(status.body()).get("bookingId").asString()).isEqualTo(id(replay.body()).toString());
            assertThat(db.sql("SELECT id FROM bookings WHERE event_id=?").param(event).query(UUID.class).single())
                .isEqualTo(id(replay.body()));
        }
    }

    @Test
    void expiryRecheckedAfterSeatLockAndOldHoldCannotConfirmAfterRehold() throws Exception {
        var old = id(allocation.hold("first", "old", new HoldRequest(event, "A")).body());
        try (var connection = dataSource.getConnection(); var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            connection.setAutoCommit(false);
            try (var statement = connection.prepareStatement(
                    "UPDATE inventory SET hold_until=clock_timestamp()-interval '1 second' WHERE event_id=? AND seat_id='A'")) {
                statement.setObject(1, event);
                statement.executeUpdate();
            }
            var confirming = pool.submit(() -> allocation.confirm("first", "confirm-old", old));
            var reholding = pool.submit(() -> allocation.hold("second", "replacement", new HoldRequest(event, "A")));
            connection.commit();
            assertThat(confirming.get(5, TimeUnit.SECONDS).body()).contains("HOLD_EXPIRED");
            var replacement = reholding.get(5, TimeUnit.SECONDS);
            assertThat(replacement.status()).isEqualTo(201);
            assertThat(allocation.confirm("first", "confirm-fresh", old).status()).isEqualTo(409);
            assertThat(allocation.confirm("second", "confirm-new", id(replacement.body())).status()).isEqualTo(201);
        }
    }

    @Test
    void concurrentRetriesReturnTheSameReceiptAndOwnershipIsEnforced() throws Exception {
        try (var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            var first = pool.submit(() -> allocation.hold("one", "hold", new HoldRequest(event, "A")));
            var retry = pool.submit(() -> allocation.hold("one", "hold", new HoldRequest(event, "A")));
            assertThat(retry.get()).isEqualTo(first.get());
            assertThat(allocation.confirm("two", "confirm", id(first.get().body())).status()).isEqualTo(404);
        }
    }

    @Test
    void rejectsWrongAudienceAndExpiredTokens() throws Exception {
        assertThat(post("/api/holds", jwt("one", "another-api", Instant.now().plusSeconds(60)), "one", requestBody("A")).statusCode()).isEqualTo(401);
        assertThat(post("/api/holds", jwt("one", "lastcall-api", Instant.now().minusSeconds(120)), "two", requestBody("A")).statusCode()).isEqualTo(401);
    }

    private UUID id(String body) {
        return UUID.fromString(json.readTree(body).get("id").asString());
    }

    private String requestBody(String seat) {
        return json.writeValueAsString(new HoldRequest(event, seat));
    }

    private HttpResponse<String> post(String path, String token, String key, String body) throws Exception {
        return HTTP.send(request(path, token, key, body), HttpResponse.BodyHandlers.ofString());
    }

    private HttpRequest request(String path, String token, String key, String body) {
        return HttpRequest.newBuilder(URI.create("http://localhost:" + port + path))
            .header("Content-Type", "application/json").header("Authorization", "Bearer " + token)
            .header("Idempotency-Key", key).POST(HttpRequest.BodyPublishers.ofString(body)).build();
    }

    private static java.security.KeyPair keys() {
        try {
            var generator = KeyPairGenerator.getInstance("RSA");
            generator.initialize(2048);
            return generator.generateKeyPair();
        } catch (Exception error) {
            throw new IllegalStateException(error);
        }
    }

    private static String jwt(String sub, String audience, Instant expires) throws Exception {
        var encoder = Base64.getUrlEncoder().withoutPadding();
        String header = "{\"alg\":\"RS256\"}";
        String payload = """
            {"sub":"%s","aud":"%s","iss":"urn:lastcall:local","exp":%d}
            """.formatted(sub, audience, expires.getEpochSecond());
        String content = encoder.encodeToString(header.getBytes(StandardCharsets.UTF_8)) + "."
            + encoder.encodeToString(payload.getBytes(StandardCharsets.UTF_8));
        var signature = Signature.getInstance("SHA256withRSA");
        signature.initSign(KEYS.getPrivate());
        signature.update(content.getBytes(StandardCharsets.UTF_8));
        return content + "." + encoder.encodeToString(signature.sign());
    }
}
