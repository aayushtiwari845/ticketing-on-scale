package dev.lastcall.ticket;

import org.springframework.amqp.core.*;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@Configuration
class TicketTopology {
    static final String EXCHANGE = "lastcall.confirmed";
    static final String QUEUE = "lastcall.tickets";
    static final String ROUTE = "booking.confirmed.v1";
    static final String DEAD = "lastcall.tickets.dead";

    @Bean
    Declarables ticketRoutes() {
        var exchange = new DirectExchange(EXCHANGE, true, false);
        var deadExchange = new DirectExchange(DEAD, true, false);
        var queue = QueueBuilder.durable(QUEUE).quorum().deliveryLimit(5)
            .deadLetterExchange(DEAD).deadLetterRoutingKey(DEAD)
            .withArgument("x-overflow", "reject-publish").withArgument("x-dead-letter-strategy", "at-least-once")
            .build();
        var deadQueue = QueueBuilder.durable(DEAD).build();
        return new Declarables(exchange, deadExchange, queue, deadQueue,
            BindingBuilder.bind(queue).to(exchange).with(ROUTE),
            BindingBuilder.bind(deadQueue).to(deadExchange).with(DEAD));
    }
}
