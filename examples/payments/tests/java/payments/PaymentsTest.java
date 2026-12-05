package payments;

import static com.example.payments.runtime.Assert.assertEquals;
import static com.example.payments.runtime.Assert.assertThrows;
import static com.example.payments.runtime.Assert.assertTrue;

import com.example.payments.BankTransfer;
import com.example.payments.Card;
import com.example.payments.CreatePaymentParams;
import com.example.payments.ListPaymentsParams;
import com.example.payments.NewPayment;
import com.example.payments.Payment;
import com.example.payments.PaymentDeclinedException;
import com.example.payments.PaymentPage;
import com.example.payments.PaymentsClient;
import com.example.payments.UnknownPaymentMethod;
import com.example.payments.runtime.ApiException;
import com.example.payments.runtime.HttpRequest;
import com.example.payments.runtime.Json;
import com.example.payments.runtime.RawResult;
import com.example.payments.runtime.Test;
import com.example.payments.testing.PaymentsExamples;
import com.example.payments.testing.PaymentsMock;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;

public class PaymentsTest {
    private static final Card CARD = Card.builder().brand("visa").last4("4242").build();

    @Test
    public void createPaymentSendsTheBodyTheApiKeyAndTheIdempotencyKey() {
        PaymentsMock mock = PaymentsMock.create((builder) -> builder.apiKey("sk_test"));
        mock.createPayment().returns(PaymentsExamples.payment().id("pay_1").amount(new BigDecimal("10.50")).status("succeeded").build());

        Payment payment = mock.client().createPayment(
            NewPayment.builder().amount(new BigDecimal("10.50")).currency("TRY").method(CARD).build(),
            CreatePaymentParams.builder().idempotencyKey("key-1").build());

        assertEquals("pay_1", payment.id());
        HttpRequest request = mock.createPayment().calls().get(0);
        assertEquals("Bearer sk_test", request.header("authorization"));
        assertEquals("key-1", request.header("idempotency-key"));
        assertEquals(Json.parse("{\"amount\":\"10.50\",\"currency\":\"TRY\",\"method\":{\"brand\":\"visa\",\"last4\":\"4242\",\"type\":\"card\"}}"),
            Json.parse(new String(request.body(), StandardCharsets.UTF_8)));
    }

    @Test
    public void aDeclinedPaymentBecomesPaymentDeclinedExceptionWithTheProblemBody() {
        PaymentsMock mock = PaymentsMock.create();
        mock.createPayment().fails(402, Map.of("code", "card_declined", "message", "Insufficient funds."));
        PaymentsClient client = mock.client();

        PaymentDeclinedException error = assertThrows(PaymentDeclinedException.class, () -> client.createPayment(
            NewPayment.builder().amount(new BigDecimal("1.00")).currency("USD").method(BankTransfer.builder().iban("TR00").build()).build()));

        assertEquals(402, error.status());
        assertEquals(Map.of("code", "card_declined", "message", "Insufficient funds."), error.body());
        assertTrue(!error.retryable(), "a decline is final");
    }

    @Test
    public void serverErrorsAreRetriedWithBackoffOnTheFakeClock() {
        PaymentsMock mock = PaymentsMock.create();
        mock.getPayment().fails(503).then().fails(503).then().returns(PaymentsExamples.payment().id("pay_2").build());

        Payment payment = mock.client().getPayment("pay_2");

        assertEquals("pay_2", payment.id());
        assertEquals(3, mock.getPayment().calls().size());
        assertEquals(300L, mock.clock().now());
        assertEquals(List.of("retry", "retry", "http.request"), mock.events().stream().map((event) -> event.name()).collect(Collectors.toList()));
        Map<String, Object> last = new LinkedHashMap<>();
        last.put("operation", "getPayment");
        last.put("status", 200L);
        last.put("ms", 300L);
        assertEquals(last, mock.events().get(2).fields());
    }

    @Test
    public void maxRetriesZeroSurfacesTheRetryableErrorImmediately() {
        PaymentsMock mock = PaymentsMock.create((builder) -> builder.maxRetries(0L));
        mock.getPayment().fails(503);
        PaymentsClient client = mock.client();

        ApiException error = assertThrows(ApiException.class, () -> client.getPayment("pay_3"));

        assertTrue(error.retryable(), "503 is retryable");
        assertEquals(1, mock.getPayment().calls().size());
    }

    @Test
    public void newStatusesAndPaymentMethodsFromTheServerDoNotBreakTheSdk() {
        PaymentsMock mock = PaymentsMock.create();
        @SuppressWarnings("unchecked")
        Map<String, Object> raw = new LinkedHashMap<>((Map<String, Object>) PaymentsExamples.payment().build().toJson());
        raw.put("status", "disputed");
        raw.put("method", Map.of("type", "wallet", "provider", "acme"));
        mock.transport().route("GET", "/payments/{id}").replyJson(200, raw);

        Payment payment = mock.client().getPayment("pay_4");

        assertEquals("disputed", payment.status());
        assertTrue(payment.method() instanceof UnknownPaymentMethod, "unknown variant");
        assertEquals("wallet", ((UnknownPaymentMethod) payment.method()).tag());
    }

    @Test
    public void listPaymentsEncodesTheQueryAndReturnsTheNextCursor() {
        PaymentsMock mock = PaymentsMock.create();
        mock.listPayments().returns(PaymentPage.builder().items(List.of(PaymentsExamples.payment().build())).nextCursor(null).build());

        PaymentPage page = mock.client().listPayments(ListPaymentsParams.builder().limit(10L).cursor("abc 1").build());

        assertEquals(1, page.items().size());
        assertTrue(!page.nextCursor().isPresent() && page.hasNextCursor(), "null cursor on the last page");
        assertTrue(mock.listPayments().calls().get(0).url().endsWith("/payments?limit=10&cursor=abc+1"), mock.listPayments().calls().get(0).url());
    }

    @Test
    public void rawResultsExposeTheResponseAndReceiptsDownloadAsBytes() {
        PaymentsMock mock = PaymentsMock.create();
        mock.refundPayment().returns(PaymentsExamples.payment().status("refunded").build());
        mock.downloadReceipt().returns(new byte[] {37, 80, 68, 70});

        RawResult<Payment> refund = mock.client().raw().refundPayment("pay_5");

        assertEquals(200, refund.response().status());
        assertEquals("refunded", refund.data().status());
        assertEquals(new byte[] {37, 80, 68, 70}, mock.client().downloadReceipt("pay_5"));
    }
}
