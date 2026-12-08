<?php
// Included only by native_cart_fixture.php on its own newly installed shop.
if (!defined('_PS_VERSION_') || !isset($context, $stateFile) || $step !== 'original-payment') {
    exit(2);
}

function lookupInvoice($key, $reference, $httpStatus, $errorCode = null) {
    $http = curl_init('http://127.0.0.1/api/sav_original_payments/' . substr($reference, 1) . '?output_format=JSON');
    curl_setopt_array($http, [
        CURLOPT_USERPWD => $key . ':', CURLOPT_TIMEOUT => 15, CURLOPT_RETURNTRANSFER => true,
    ]);
    $result = json_decode(curl_exec($http), true);
    verify(curl_getinfo($http, CURLINFO_HTTP_CODE) === $httpStatus, 'Payment lookup HTTP status ' . $httpStatus);
    if ($errorCode !== null) {
        verify((int) ($result['errors'][0]['code'] ?? 0) === $errorCode, 'Payment lookup refusal ' . $errorCode);
    }
    return $result;
}

$state = json_decode(file_get_contents($stateFile), true);
$buyer = createGuest('payment-fixture@example.test');
$cart = createCart($context, $buyer, $state['product'], 6);
$orderId = placeOrder($cart);
$order = new Order($orderId);
$db = Db::getInstance();
$invoice = $db->getRow('SELECT i.id_order_invoice, i.number, l.id_order_payment FROM ' . _DB_PREFIX_ . 'order_invoice i
    JOIN ' . _DB_PREFIX_ . 'order_invoice_payment l ON i.id_order_invoice=l.id_order_invoice AND i.id_order=l.id_order
    WHERE i.id_order=' . $orderId);
verify($invoice && $invoice['number'] > 0, 'Offline invoice fixture');
$invoiceId = (int) $invoice['id_order_invoice'];
$paymentId = (int) $invoice['id_order_payment'];
$reference = sprintf('#IN%06d', $invoice['number']);
$ordersWhere = 'id_order=' . $orderId;
$paymentsWhere = 'id_order_payment=' . $paymentId;
$linksWhere = 'id_order_invoice=' . $invoiceId . ' AND id_order_payment=' . $paymentId;
$reader = new WebserviceKey();
$reader->key = bin2hex(random_bytes(16));
$reader->description = 'Disposable original payment test';
$reader->active = true;
verify($reader->add(), 'Payment reader credential');
verify(WebserviceKey::setPermissionForAccount($reader->id, ['sav_original_payments' => ['GET' => true]]),
    'Dedicated payment read permission');
$reader->associateTo(1);
$permissions = $db->executeS('SELECT resource, method FROM '._DB_PREFIX_.'webservice_permission
    WHERE id_webservice_account=' . (int) $reader->id);
verify($permissions === [['resource' => 'sav_original_payments', 'method' => 'GET']], 'Read-only fixture identity');

verify($db->update('order_payment', ['transaction_id' => 'ch_FixtureOriginal'], $paymentsWhere), 'Charge fixture');
lookupInvoice($reader->key, $reference, 400, 23001); // Check payment with a Stripe-looking id
verify($db->update('orders', ['module' => 'stripe_official'], $ordersWhere), 'Stripe module fixture');
$payment = lookupInvoice($reader->key, $reference, 200);
verify($payment === [
    'invoice_ref' => $reference, 'invoice_id' => $invoiceId, 'order_id' => $orderId,
    'order_reference' => $order->reference, 'cart_id' => (int) $cart->id,
    'beneficiary_email_sha256' => hash('sha256', $buyer->email), 'paid_amount_cents' => 2400,
    'currency' => 'EUR', 'payment_id' => 'ch_FixtureOriginal',
], 'Exact linked payment projection');
$frenchReference = '#FA' . substr($reference, 3);
lookupInvoice($reader->key, $frenchReference, 200);
$en = Language::getIdByIso('en');
$fr = Language::getIdByIso('fr');
verify(Configuration::updateValue('PS_INVOICE_PREFIX', [$en => '#IN', $fr => '#FR']), 'Change French printed prefix');
lookupInvoice($reader->key, $frenchReference, 400, 23001);
lookupInvoice($reader->key, $reference, 200);
verify(Configuration::updateValue('PS_INVOICE_PREFIX', [$en => '#IN', $fr => '#FA']), 'Restore printed prefixes');
verify(Configuration::updateValue('PS_INVOICE_USE_YEAR', 1), 'Add printed year');
lookupInvoice($reader->key, $reference, 400, 23001);
verify(Configuration::updateValue('PS_INVOICE_USE_YEAR', 0), 'Restore native invoice format');
lookupInvoice($reader->key, '#IN999999', 400, 23001);

verify($db->update('order_invoice_payment', ['id_order' => $orderId + 100], $linksWhere), 'Mismatched join fixture');
lookupInvoice($reader->key, $reference, 400, 23001);
verify($db->update('order_invoice_payment', ['id_order' => $orderId], $linksWhere), 'Restore native join');
verify($db->update('order_payment', ['order_reference' => 'MISMATCH'], $paymentsWhere), 'Mismatched payment order fixture');
lookupInvoice($reader->key, $reference, 400, 23001);
verify($db->update('order_payment', ['order_reference' => $order->reference], $paymentsWhere), 'Restore payment order');

foreach ([['id_currency' => 999], ['amount' => '0.000000'], ['amount' => '24.009000'],
    ['transaction_id' => 'pi_InvalidForOfficial']] as $invalid) {
    verify($db->update('order_payment', $invalid, $paymentsWhere), 'Invalid payment fixture');
    lookupInvoice($reader->key, $reference, 400, 23001);
    verify($db->update('order_payment', ['id_currency' => $cart->id_currency, 'amount' => '24.000000',
        'transaction_id' => 'ch_FixtureOriginal'], $paymentsWhere), 'Restore payment data');
}

$otherPayment = new OrderPayment();
$otherPayment->order_reference = $order->reference;
$otherPayment->id_currency = $cart->id_currency;
$otherPayment->amount = 24;
$otherPayment->payment_method = 'Stripe';
$otherPayment->transaction_id = 'ch_FixtureOriginal';
verify($otherPayment->add(), 'Duplicate transaction fixture');
lookupInvoice($reader->key, $reference, 400, 23002);
$otherPayment->transaction_id = 'ch_FixtureAnother';
verify($otherPayment->update(), 'Different charge fixture');
verify($db->insert('order_invoice_payment', ['id_order' => $orderId, 'id_order_invoice' => $invoiceId,
    'id_order_payment' => $otherPayment->id]), 'Ambiguous invoice fixture');
lookupInvoice($reader->key, $reference, 400, 23002);
verify($db->delete('order_invoice_payment', 'id_order_payment=' . (int) $otherPayment->id), 'Remove ambiguous link');
verify($db->insert('order_invoice_payment', ['id_order' => $orderId, 'id_order_invoice' => $invoiceId + 100,
    'id_order_payment' => $paymentId]), 'Shared payment fixture');
lookupInvoice($reader->key, $reference, 400, 23002);
verify($db->delete('order_invoice_payment', 'id_order_invoice=' . ($invoiceId + 100)), 'Remove shared link');

verify($db->update('orders', ['module' => 'ciklik'], $ordersWhere), 'Ciklik module fixture');
verify($db->update('order_payment', ['payment_method' => 'Stripe (Ciklik)', 'transaction_id' => 'pi_FixtureCiklik'],
    $paymentsWhere), 'Ciklik Stripe fixture');
verify(lookupInvoice($reader->key, $reference, 200)['payment_id'] === 'pi_FixtureCiklik', 'Ciklik native paid transaction');
foreach (['Paypal (Ciklik)', 'Payplug (Ciklik)', 'Ciklik'] as $method) {
    verify($db->update('order_payment', ['payment_method' => $method], $paymentsWhere), 'Non-Stripe Ciklik payment');
    lookupInvoice($reader->key, $reference, 400, 23001);
}
verify($db->delete('order_invoice_payment', $linksWhere), 'Remove native link');
lookupInvoice($reader->key, $reference, 400, 23001);
