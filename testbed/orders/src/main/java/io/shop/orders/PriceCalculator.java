package io.shop.orders;

import io.shop.control.Switches;
import org.springframework.stereotype.Component;

@Component
class PriceCalculator {

    private static final int DISCOUNT_FROM = 5;

    private final Switches switches;

    PriceCalculator(Switches switches) {
        this.switches = switches;
    }

    /** The {@code bad_release} switch stands for a new version with a broken discount rule. */
    int total(Product product, int quantity) {
        if (switches.isOn("bad_release") && quantity >= DISCOUNT_FROM) {
            throw new IllegalStateException("No discount tier for quantity " + quantity);
        }
        return product.priceCents() * quantity;
    }
}
