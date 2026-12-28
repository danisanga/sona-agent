FROM gradle:9.9.4-jdk21 AS build
WORKDIR /testbed
COPY . .
RUN gradle --no-daemon :orders:bootJar :orders:telemetryAgent :payments:bootJar :traffic:jar

FROM eclipse-temurin:21-jre AS service
COPY --from=build /testbed/orders/build/agent/telemetry-agent.jar /
ENTRYPOINT ["java", "-javaagent:/telemetry-agent.jar", "-Xmx192m", "-jar", "/app.jar"]

FROM service AS orders
COPY --from=build /testbed/orders/build/libs/orders.jar /app.jar

FROM service AS payments
COPY --from=build /testbed/payments/build/libs/payments.jar /app.jar

FROM eclipse-temurin:21-jre AS traffic
COPY --from=build /testbed/traffic/build/libs/traffic.jar /app.jar
ENTRYPOINT ["java", "-Xmx64m", "-jar", "/app.jar"]
