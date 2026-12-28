package io.shop.traffic;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/**
 * Sends orders at a fixed rate. Requests start on schedule even when earlier ones are slow, as with
 * real customers, so a slow service receives the same load as a healthy one.
 */
public final class Traffic {

    private static final int PRODUCTS = 20;
    private static final int MAX_QUANTITY = 6;

    private Traffic() {}

    public static void main(String[] args) throws InterruptedException {
        URI target = URI.create(System.getenv().getOrDefault("TARGET", "http://localhost:8080/orders"));
        double perSecond = Double.parseDouble(System.getenv().getOrDefault("RATE", "4"));
        long seconds = Long.parseLong(System.getenv().getOrDefault("SECONDS", "0"));

        try (var client = HttpClient.newHttpClient();
                var schedule = Executors.newSingleThreadScheduledExecutor()) {
            var number = new int[1];
            schedule.scheduleAtFixedRate(
                    () -> client.sendAsync(order(target, number[0]++), HttpResponse.BodyHandlers.discarding()),
                    0, Math.round(1_000_000 / perSecond), TimeUnit.MICROSECONDS);
            if (seconds == 0) {
                Thread.currentThread().join();
            }
            Thread.sleep(Duration.ofSeconds(seconds));
            schedule.shutdownNow();
        }
    }

    /** Cycles through products and quantities, so every run sends the same orders. */
    static HttpRequest order(URI target, int number) {
        String body = "{\"sku\":\"sku-%d\",\"quantity\":%d}"
                .formatted(number % PRODUCTS + 1, number % MAX_QUANTITY + 1);
        return HttpRequest.newBuilder(target)
                .timeout(Duration.ofSeconds(30))
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(body))
                .build();
    }
}
