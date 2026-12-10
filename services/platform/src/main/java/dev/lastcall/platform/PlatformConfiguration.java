package dev.lastcall.platform;

import java.util.UUID;
import java.util.regex.Pattern;
import jakarta.servlet.DispatcherType;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import org.slf4j.MDC;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.Ordered;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.oauth2.core.*;
import org.springframework.security.oauth2.jwt.*;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.web.filter.OncePerRequestFilter;

@Configuration
public class PlatformConfiguration {
    private static final Pattern REQUEST_ID = Pattern.compile("[A-Za-z0-9._-]{1,80}");

    @Bean
    SecurityFilterChain security(HttpSecurity http, JwtDecoder decoder) {
        return http.csrf(AbstractHttpConfigurer::disable)
            .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
            .authorizeHttpRequests(auth -> auth
                .dispatcherTypeMatchers(DispatcherType.ERROR).permitAll()
                .requestMatchers(HttpMethod.GET, "/actuator/health", "/actuator/health/**",
                    "/actuator/prometheus", "/api/events", "/api/events/**").permitAll()
                .requestMatchers("/api/**").authenticated()
                .anyRequest().denyAll())
            .oauth2ResourceServer(oauth -> oauth.jwt(jwt -> jwt.decoder(decoder)).authenticationEntryPoint((request, response, error) -> {
                response.setStatus(401);
                response.setHeader("WWW-Authenticate", "Bearer");
                response.setContentType(MediaType.APPLICATION_JSON_VALUE);
                response.getWriter().write("{\"code\":\"AUTH_REQUIRED\"}");
            }))
            .build();
    }

    @Bean
    OAuth2TokenValidator<Jwt> ticketTokenValidator(@Value("${app.issuer}") String issuer,
                                                  @Value("${app.audience}") String audience) {
        return new DelegatingOAuth2TokenValidator<>(JwtValidators.createDefaultWithIssuer(issuer), jwt ->
            jwt.getExpiresAt() != null && jwt.getSubject() != null && !jwt.getSubject().isBlank()
                && jwt.getSubject().length() <= 120 && jwt.getAudience() != null && jwt.getAudience().contains(audience)
                ? OAuth2TokenValidatorResult.success()
                : OAuth2TokenValidatorResult.failure(new OAuth2Error("invalid_token")));
    }

    @Bean
    JwtDecoder jwtDecoder(
            @Value("${spring.security.oauth2.resourceserver.jwt.public-key-location}") org.springframework.core.io.Resource publicKey,
            OAuth2TokenValidator<Jwt> ticketTokenValidator) throws IOException {
        try (var input = publicKey.getInputStream()) {
            var rsa = org.springframework.security.converter.RsaKeyConverters.x509().convert(input);
            var decoder = NimbusJwtDecoder.withPublicKey(rsa).build();
            decoder.setJwtValidator(ticketTokenValidator);
            return decoder;
        }
    }

    @Bean
    FilterRegistrationBean<OncePerRequestFilter> requestIdFilter() {
        var filter = new FilterRegistrationBean<OncePerRequestFilter>(new OncePerRequestFilter() {
            @Override
            protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
                    throws ServletException, IOException {
                String id = request.getHeader("X-Request-ID");
                if (id == null || !REQUEST_ID.matcher(id).matches()) id = UUID.randomUUID().toString();
                response.setHeader("X-Request-ID", id);
                try (var ignored = MDC.putCloseable("requestId", id)) {
                    chain.doFilter(request, response);
                }
            }
        });
        filter.setOrder(Ordered.HIGHEST_PRECEDENCE);
        return filter;
    }
}
