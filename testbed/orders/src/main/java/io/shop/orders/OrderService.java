package io.shop.orders;

import io.shop.orders.OrderController.OrderResponse;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;

@Service
class OrderService {

    private static final Logger log = LoggerFactory.getLogger(OrderService.class);

    private final OrderRepository repository;
    private final PriceCalculator prices;
    private final RestClient payments;

    OrderService(OrderRepository repository, PriceCalculator prices, RestClient payments) {
        this.repository = repository;
        this.prices = prices;
        this.payments = payments;
    }

    OrderResponse place(String sku, int quantity) {
        Product product = repository.findProduct(sku);
        int totalCents = prices.total(product, quantity);
        payments.post()
                .uri("/payments")
                .contentType(MediaType.APPLICATION_JSON)
                .body(Map.of("amountCents", totalCents))
                .retrieve()
                .toBodilessEntity();
        long id = repository.save(sku, quantity, totalCents);
        log.info("Order accepted: sku={} quantity={}", sku, quantity);
        return new OrderResponse(id, totalCents);
    }
}
