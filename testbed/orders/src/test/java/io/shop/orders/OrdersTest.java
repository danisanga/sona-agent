package io.shop.orders;

import static org.assertj.core.api.Assertions.assertThat;

import com.sun.net.httpserver.HttpServer;
import com.zaxxer.hikari.HikariDataSource;
import io.shop.control.Switches;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.SpringBootTest.WebEnvironment;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.postgresql.PostgreSQLContainer;
import org.testcontainers.utility.MountableFile;

@SpringBootTest(webEnvironment = WebEnvironment.RANDOM_PORT)
class OrdersTest {

    private static final AtomicInteger PAYMENTS = new AtomicInteger();
    private static final PostgreSQLContainer DATABASE = new PostgreSQLContainer("postgres:18-alpine")
            .withDatabaseName("shop").withUsername("shop").withPassword("shop")
            .withCopyFileToContainer(MountableFile.forHostPath("../postgres/schema.sql"),
                    "/docker-entrypoint-initdb.d/schema.sql");

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) throws IOException {
        DATABASE.start();
        HttpServer payments = HttpServer.create(new InetSocketAddress("localhost", 0), 0);
        payments.createContext("/payments", exchange -> {
            PAYMENTS.incrementAndGet();
            exchange.sendResponseHeaders(200, -1);
            exchange.close();
        });
        payments.start();
        registry.add("spring.datasource.url", DATABASE::getJdbcUrl);
        registry.add("payments.url", () -> "http://localhost:" + payments.getAddress().getPort());
        registry.add("control.port", () -> 0);
        registry.add("spring.datasource.hikari.connection-timeout", () -> 500);
    }

    @LocalServerPort
    private int port;

    @Autowired
    private Switches switches;

    @Autowired
    private HikariDataSource pool;

    @Autowired
    private JdbcTemplate database;

    private final HttpClient http = HttpClient.newHttpClient();

    @AfterEach
    void switchOff() throws Exception {
        for (String name : new String[] {"slow_query", "connection_leak", "bad_release"}) {
            control("DELETE", "/" + name);
        }
        assertThat(order(1)).as("works normally again").isEqualTo(201);
        assertThat(pool.getHikariPoolMXBean().getActiveConnections()).isZero();
    }

    @Test
    void anOrderIsPaidAndStored() throws Exception {
        int paid = PAYMENTS.get();
        long stored = ordersStored();
        assertThat(order(2)).isEqualTo(201);
        assertThat(PAYMENTS.get()).isEqualTo(paid + 1);
        assertThat(ordersStored()).isEqualTo(stored + 1);
    }

    @Test
    void slowQueryDelaysOrdersWithoutFailingThem() throws Exception {
        assertThat(timeOrder()).isLessThan(Duration.ofMillis(400));
        control("PUT", "/slow_query?1");
        assertThat(timeOrder()).isGreaterThan(Duration.ofMillis(600));
        control("DELETE", "/slow_query");
        assertThat(timeOrder()).isLessThan(Duration.ofMillis(400));
    }

    @Test
    void connectionLeakEmptiesThePoolUntilOrdersFail() throws Exception {
        control("PUT", "/connection_leak?1");
        for (int i = 1; i < pool.getMaximumPoolSize(); i++) {
            assertThat(order(1)).isEqualTo(201);
            assertThat(pool.getHikariPoolMXBean().getActiveConnections()).isEqualTo(i);
        }
        // The last connection is kept by the read, so saving the order times out.
        assertThat(order(1)).isEqualTo(500);
        assertThat(order(1)).isEqualTo(500);
    }

    @Test
    void badReleaseFailsOnlySomeOrders() throws Exception {
        control("PUT", "/bad_release?1");
        assertThat(order(1)).isEqualTo(201);
        assertThat(order(5)).isEqualTo(500);
    }

    @Test
    void twoSwitchesCanBeOnTogether() throws Exception {
        control("PUT", "/bad_release?1");
        control("PUT", "/slow_query?1");
        assertThat(timeOrder()).isGreaterThan(Duration.ofMillis(600));
        assertThat(order(5)).isEqualTo(500);
    }

    private Duration timeOrder() throws Exception {
        long start = System.nanoTime();
        assertThat(order(1)).isEqualTo(201);
        return Duration.ofNanos(System.nanoTime() - start);
    }

    private int order(int quantity) throws Exception {
        return send(HttpRequest.newBuilder(URI.create("http://localhost:" + port + "/orders"))
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(
                        "{\"sku\":\"sku-1\",\"quantity\":" + quantity + "}"))
                .build());
    }

    private void control(String method, String path) throws Exception {
        assertThat(send(HttpRequest.newBuilder(URI.create("http://localhost:" + switches.port() + path))
                .method(method, HttpRequest.BodyPublishers.noBody())
                .build())).isEqualTo(204);
    }

    private int send(HttpRequest request) throws Exception {
        return http.send(request, HttpResponse.BodyHandlers.discarding()).statusCode();
    }

    private long ordersStored() {
        Long count = database.queryForObject("SELECT count(*) FROM orders", Long.class);
        return count == null ? 0 : count;
    }
}
