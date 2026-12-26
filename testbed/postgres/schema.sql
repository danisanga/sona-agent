CREATE TABLE products (sku text PRIMARY KEY, price_cents integer NOT NULL);
INSERT INTO products SELECT 'sku-' || n, 500 + n * 100 FROM generate_series(1, 20) n;

CREATE TABLE orders (
    id bigserial PRIMARY KEY,
    sku text NOT NULL REFERENCES products,
    quantity integer NOT NULL,
    total_cents integer NOT NULL
);

-- The query time is a parameter, so a slow query looks the same as a normal one in telemetry.
CREATE FUNCTION product_for_order(wanted text, seconds double precision)
RETURNS TABLE (sku text, price_cents integer)
LANGUAGE sql VOLATILE
AS 'SELECT p.sku, p.price_cents
    FROM products p, LATERAL (SELECT pg_sleep(seconds)) pause
    WHERE p.sku = wanted';
