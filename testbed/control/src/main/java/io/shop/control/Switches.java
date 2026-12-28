package io.shop.control;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.net.InetSocketAddress;
import java.util.Map;
import java.util.OptionalDouble;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Named values set over HTTP: {@code PUT /name?1.5} switches on, {@code DELETE /name} switches off.
 *
 * <p>Runs on its own port and JDK server, which the telemetry agent is told to ignore, and never
 * logs. Recorded telemetry must not reveal that a switch exists.
 */
public final class Switches implements AutoCloseable {

    private final Map<String, Double> values = new ConcurrentHashMap<>();
    private final HttpServer server;

    public Switches(int port) {
        try {
            server = HttpServer.create(new InetSocketAddress(port), 0);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
        server.createContext("/", this::handle);
        server.start();
    }

    public OptionalDouble value(String name) {
        Double value = values.get(name);
        return value == null ? OptionalDouble.empty() : OptionalDouble.of(value);
    }

    public boolean isOn(String name) {
        return values.containsKey(name);
    }

    public int port() {
        return server.getAddress().getPort();
    }

    private void handle(HttpExchange exchange) throws IOException {
        String name = exchange.getRequestURI().getPath().substring(1);
        int status = 204;
        switch (exchange.getRequestMethod()) {
            case "PUT" -> values.put(name, Double.valueOf(exchange.getRequestURI().getQuery()));
            case "DELETE" -> values.remove(name);
            default -> status = 405;
        }
        exchange.sendResponseHeaders(status, -1);
        exchange.close();
    }

    @Override
    public void close() {
        server.stop(0);
    }
}
