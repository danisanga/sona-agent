plugins {
    id("org.springframework.boot")
}

val telemetryAgent by configurations.creating

dependencies {
    implementation(platform("org.springframework.boot:spring-boot-dependencies:4.2.1"))
    implementation(project(":control"))
    implementation("org.springframework.boot:spring-boot-starter-webmvc")
    implementation("org.springframework.boot:spring-boot-starter-jdbc")
    implementation("org.springframework.boot:spring-boot-starter-restclient")
    runtimeOnly("org.postgresql:postgresql")
    telemetryAgent("io.opentelemetry.javaagent:opentelemetry-javaagent:2.34.0")

    testImplementation("org.springframework.boot:spring-boot-starter-test")
    testImplementation("org.testcontainers:testcontainers-postgresql:2.0.5")
    testRuntimeOnly("org.junit.platform:junit-platform-launcher")
}

tasks.register<Copy>("telemetryAgent") {
    from(telemetryAgent) { rename { "telemetry-agent.jar" } }
    into(layout.buildDirectory.dir("agent"))
}
