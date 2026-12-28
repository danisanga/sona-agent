tasks.named<Jar>("jar") {
    manifest { attributes("Main-Class" to "io.shop.traffic.Traffic") }
}
