import json
import unittest
from decimal import Decimal

from payments import ApiError, BankTransfer, Card, NewPayment, PaymentDeclinedError, UnknownPaymentMethod
from payments.testing import examples, mock_client

CARD = Card(brand="visa", last4="4242")


class PaymentsTest(unittest.TestCase):
    def test_create_payment_sends_the_body_the_api_key_and_the_idempotency_key(self):
        client, mock = mock_client(api_key="sk_test")
        mock.create_payment.returns(examples.Payment(id="pay_1", amount=Decimal("10.50"), status="succeeded"))

        payment = client.create_payment(NewPayment(amount=Decimal("10.50"), currency="TRY", method=CARD), idempotency_key="key-1")

        self.assertEqual(payment.id, "pay_1")
        request = mock.create_payment.calls[0]
        self.assertEqual(request.header("authorization"), "Bearer sk_test")
        self.assertEqual(request.header("idempotency-key"), "key-1")
        self.assertEqual(json.loads(request.body), {"amount": "10.50", "currency": "TRY", "method": {"type": "card", "brand": "visa", "last4": "4242"}})

    def test_a_declined_payment_becomes_payment_declined_error_with_the_problem_body(self):
        client, mock = mock_client()
        mock.create_payment.fails(402, {"code": "card_declined", "message": "Insufficient funds."})

        with self.assertRaises(PaymentDeclinedError) as caught:
            client.create_payment(NewPayment(amount=Decimal("1.00"), currency="USD", method=BankTransfer(iban="TR00")))

        self.assertEqual(caught.exception.status, 402)
        self.assertEqual(caught.exception.body, {"code": "card_declined", "message": "Insufficient funds."})
        self.assertFalse(caught.exception.retryable)

    def test_5xx_responses_are_retried_with_backoff_on_the_fake_clock(self):
        client, mock = mock_client()
        mock.get_payment.fails(503).then.fails(503).then.returns(examples.Payment(id="pay_2"))

        payment = client.get_payment("pay_2")

        self.assertEqual(payment.id, "pay_2")
        self.assertEqual(len(mock.get_payment.calls), 3)
        self.assertEqual(mock.clock.now(), 300)
        self.assertEqual([name for name, _ in mock.events], ["retry", "retry", "http.request"])
        self.assertEqual(mock.events[-1][1], {"operation": "getPayment", "status": 200, "ms": 300})

    def test_max_retries_0_surfaces_the_retryable_error_immediately(self):
        client, mock = mock_client(max_retries=0)
        mock.get_payment.fails(503)

        with self.assertRaises(ApiError) as caught:
            client.get_payment("pay_3")

        self.assertTrue(caught.exception.retryable)
        self.assertEqual(len(mock.get_payment.calls), 1)

    def test_new_statuses_and_payment_methods_from_the_server_do_not_break_the_sdk(self):
        client, mock = mock_client()
        mock.get_payment.returns({**examples.Payment().to_json(), "amount": "1.00", "status": "disputed", "method": {"type": "wallet", "provider": "acme"}})

        payment = client.get_payment("pay_4")

        self.assertEqual(payment.status, "disputed")
        self.assertIsInstance(payment.method, UnknownPaymentMethod)
        self.assertEqual(payment.method.tag, "wallet")

    def test_list_payments_encodes_the_query_and_returns_the_next_cursor(self):
        client, mock = mock_client()
        mock.list_payments.returns({"items": [{**examples.Payment().to_json(), "amount": "1.00"}], "nextCursor": None})

        page = client.list_payments(limit=10, cursor="abc 1")

        self.assertEqual(len(page.items), 1)
        self.assertIsNone(page.next_cursor)
        self.assertRegex(mock.list_payments.calls[0].url, r"/payments\?limit=10&cursor=abc\+1$")

    def test_raw_results_expose_the_response_and_receipts_download_as_bytes(self):
        client, mock = mock_client()
        mock.refund_payment.returns(examples.Payment(status="refunded"))
        mock.download_receipt.returns(b"%PDF")

        refund = client.raw.refund_payment("pay_5")
        self.assertEqual(refund.response.status, 200)
        self.assertEqual(refund.data.status, "refunded")
        self.assertEqual(client.download_receipt("pay_5"), b"%PDF")


if __name__ == "__main__":
    unittest.main()
