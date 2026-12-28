package io.shop.payments;

import io.shop.control.Switches;
import java.util.concurrent.ThreadLocalRandom;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

@RestController
class PaymentController {

    record PaymentRequest(int amountCents) {}

    record PaymentResponse(String status) {}

    private static final Logger log = LoggerFactory.getLogger(PaymentController.class);
    private static final double NORMAL_SECONDS = 0.03;

    private final Switches switches;

    PaymentController(Switches switches) {
        this.switches = switches;
    }

    /** {@code latency} is the mean response time in seconds. */
    @PostMapping("/payments")
    PaymentResponse pay(@RequestBody PaymentRequest request) throws InterruptedException {
        double mean = switches.value("latency").orElse(NORMAL_SECONDS);
        Thread.sleep((long) (1000 * mean * ThreadLocalRandom.current().nextDouble(0.6, 1.4)));
        log.info("Payment accepted: amountCents={}", request.amountCents());
        return new PaymentResponse("accepted");
    }
}
