package io.shop.payments;

import static org.assertj.core.api.Assertions.assertThat;

import io.shop.control.Switches;
import io.shop.payments.PaymentController.PaymentRequest;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import org.junit.jupiter.api.Test;

class PaymentControllerTest {

    @Test
    void latencyDelaysResponsesOnlyWhileSwitchedOn() throws Exception {
        try (Switches switches = new Switches(0)) {
            PaymentController controller = new PaymentController(switches);
            assertThat(millis(controller)).isLessThan(200);
            send(switches, "PUT", "/latency?0.5");
            assertThat(millis(controller)).isGreaterThanOrEqualTo(300);
            send(switches, "DELETE", "/latency");
            assertThat(millis(controller)).isLessThan(200);
        }
    }

    private static long millis(PaymentController controller) throws InterruptedException {
        long start = System.nanoTime();
        assertThat(controller.pay(new PaymentRequest(100)).status()).isEqualTo("accepted");
        return (System.nanoTime() - start) / 1_000_000;
    }

    private static void send(Switches switches, String method, String path) throws Exception {
        URI uri = URI.create("http://localhost:" + switches.port() + path);
        HttpClient.newHttpClient().send(
                HttpRequest.newBuilder(uri).method(method, HttpRequest.BodyPublishers.noBody()).build(),
                HttpResponse.BodyHandlers.discarding());
    }
}
