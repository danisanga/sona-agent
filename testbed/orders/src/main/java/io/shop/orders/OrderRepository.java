package io.shop.orders;

import io.shop.control.Switches;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.Queue;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.ThreadLocalRandom;
import javax.sql.DataSource;
import org.springframework.stereotype.Repository;

@Repository
class OrderRepository {

    private static final double NORMAL_SECONDS = 0.004;

    private final DataSource dataSource;
    private final Switches switches;
    private final Queue<Connection> unreturned = new ConcurrentLinkedQueue<>();

    OrderRepository(DataSource dataSource, Switches switches) {
        this.dataSource = dataSource;
        this.switches = switches;
    }

    /**
     * {@code slow_query} is the mean query time in seconds. It is passed as a query parameter,
     * because telemetry records the statement but not its parameters.
     *
     * <p>{@code connection_leak} is the share of calls that do not return their connection.
     */
    Product findProduct(String sku) {
        returnConnectionsIfSwitchedOff();
        double mean = switches.value("slow_query").orElse(NORMAL_SECONDS);
        boolean keep = ThreadLocalRandom.current().nextDouble()
                < switches.value("connection_leak").orElse(0);
        try {
            Connection connection = dataSource.getConnection();
            try (PreparedStatement query = connection.prepareStatement(
                    "SELECT sku, price_cents FROM product_for_order(?, ?)")) {
                query.setString(1, sku);
                query.setDouble(2, mean * ThreadLocalRandom.current().nextDouble(0.6, 1.4));
                try (ResultSet rows = query.executeQuery()) {
                    if (!rows.next()) {
                        throw new IllegalArgumentException("Unknown product " + sku);
                    }
                    return new Product(rows.getString("sku"), rows.getInt("price_cents"));
                }
            } finally {
                if (keep) {
                    unreturned.add(connection);
                } else {
                    connection.close();
                }
            }
        } catch (SQLException e) {
            throw new IllegalStateException("Could not read product " + sku, e);
        }
    }

    long save(String sku, int quantity, int totalCents) {
        try (Connection connection = dataSource.getConnection();
                PreparedStatement insert = connection.prepareStatement(
                        "INSERT INTO orders (sku, quantity, total_cents) VALUES (?, ?, ?) RETURNING id")) {
            insert.setString(1, sku);
            insert.setInt(2, quantity);
            insert.setInt(3, totalCents);
            try (ResultSet rows = insert.executeQuery()) {
                rows.next();
                return rows.getLong("id");
            }
        } catch (SQLException e) {
            throw new IllegalStateException("Could not save order", e);
        }
    }

    private void returnConnectionsIfSwitchedOff() {
        if (switches.isOn("connection_leak")) {
            return;
        }
        for (Connection c = unreturned.poll(); c != null; c = unreturned.poll()) {
            try {
                c.close();
            } catch (SQLException e) {
                throw new IllegalStateException("Could not return connection", e);
            }
        }
    }
}
