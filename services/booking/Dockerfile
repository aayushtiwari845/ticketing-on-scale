FROM eclipse-temurin:21.0.11_10-jdk-jammy AS build
WORKDIR /src
COPY . .
RUN --mount=type=cache,target=/root/.m2 sh mvnw -B -ntp -pl services/booking -am -DskipTests package
FROM eclipse-temurin:21.0.11_10-jre-jammy
WORKDIR /app
COPY --from=build /src/services/booking/target/booking-1.0.0-SNAPSHOT.jar /app/service.jar
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["java","-XX:MaxRAMPercentage=70","-jar","/app/service.jar"]
