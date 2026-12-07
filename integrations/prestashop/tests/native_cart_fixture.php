<?php
// Executed inside the disposable containers created by native_cart.py.
if (PHP_SAPI !== 'cli' || getenv('SAV_NATIVE_FIXTURE') !== 'disposable'
    || !preg_match('/^sav-cart-[a-f0-9]{12}-db$/D', (string) getenv('DB_SERVER'))) {
    exit(2);
}
$_SERVER['HTTP_HOST'] = $_SERVER['SERVER_NAME'] = $_SERVER['REMOTE_ADDR'] = '127.0.0.1';
$_SERVER['REQUEST_URI'] = '/';
require '/var/www/html/config/config.inc.php';
require_once '/var/www/html/app/AppKernel.php';
$kernel = new AppKernel('prod', false);
$kernel->boot();

function verify($condition, $message) {
    if (!$condition) {
        echo $message, PHP_EOL;
        exit(1);
    }
}

function createGuest($email) {
    $customer = new Customer();
    $customer->firstname = 'Test';
    $customer->lastname = 'Fixture';
    $customer->email = $email;
    $customer->passwd = Tools::hash(bin2hex(random_bytes(16)));
    $customer->is_guest = true;
    $customer->id_default_group = (int) Configuration::get('PS_GUEST_GROUP');
    $customer->id_shop = $customer->id_shop_group = 1;
    verify($customer->add(), 'Guest creation');
    $customer->addGroups([$customer->id_default_group]);
    return $customer;
}

function createCart($context, $guest, $product, $quantity) {
    $context->customer = $guest;
    $guest->logged = true;
    $address = new Address();
    $address->id_customer = $guest->id;
    $address->id_country = $context->country->id;
    $address->firstname = $guest->firstname;
    $address->lastname = $guest->lastname;
    $address->address1 = '1 rue de Test';
    $address->postcode = '75001';
    $address->city = 'Paris';
    $address->alias = 'Fixture';
    $address->phone = '0100000000';
    verify($address->add(), 'Guest address');
    $cart = new Cart();
    $cart->id_customer = $guest->id;
    $cart->secure_key = $guest->secure_key;
    $cart->id_address_delivery = $cart->id_address_invoice = $address->id;
    $cart->id_currency = $context->currency->id;
    $cart->id_lang = $context->language->id;
    $cart->id_shop = $cart->id_shop_group = 1;
    verify($cart->add(), 'Cart creation');
    $context->cart = $cart;
    $context->cookie->id_cart = $cart->id;
    verify($cart->updateQty($quantity, $product) === true, 'Add product');
    return $cart;
}

function placeOrder($cart) {
    $payment = Module::getInstanceByName('ps_checkpayment');
    verify($payment && $payment->active, 'Offline payment fixture');
    $payment->validateOrder($cart->id, (int) Configuration::get('PS_OS_PAYMENT'),
        $cart->getOrderTotal(true), 'Offline fixture', null, [], null, false, $cart->secure_key);
    verify($payment->currentOrder > 0, 'Order creation');
    return (int) $payment->currentOrder;
}

function createProduct() {
    $product = new Product();
    $product->name = array_fill_keys(Language::getIDs(false), 'Fixture');
    $product->link_rewrite = array_fill_keys(Language::getIDs(false), 'fixture');
    $product->price = '4.00';
    $product->active = $product->available_for_order = $product->show_price = true;
    $product->is_virtual = true;
    $product->id_category_default = 2;
    $product->id_tax_rules_group = 0;
    verify($product->add(), 'Product creation');
    $product->addToCategories([2]);
    StockAvailable::setQuantity($product->id, 0, 100);
    return (int) $product->id;
}

function issueRequest($key, $body, $status) {
    $http = curl_init('http://127.0.0.1/api/sav_vouchers?output_format=JSON');
    curl_setopt_array($http, [
        CURLOPT_POST => true, CURLOPT_POSTFIELDS => json_encode($body),
        CURLOPT_HTTPHEADER => ['Content-Type: application/json'], CURLOPT_USERPWD => $key . ':',
        CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 15,
    ]);
    $result = json_decode(curl_exec($http), true);
    verify(curl_getinfo($http, CURLINFO_HTTP_CODE) === $status, 'Unexpected issuance HTTP status');
    return $result;
}

$context = Context::getContext();
$context->shop = new Shop(1);
$context->employee = new Employee(1);
Shop::setContext(Shop::CONTEXT_SHOP, 1);
$context->language = new Language((int) Configuration::get('PS_LANG_DEFAULT'));
$context->country = new Country((int) Configuration::get('PS_COUNTRY_DEFAULT'));
$context->currency = new Currency((int) Configuration::get('PS_CURRENCY_DEFAULT'));
$context->link = new Link('http://', 'http://');
verify(_PS_VERSION_ === '8.2.8' && $context->currency->iso_code === 'EUR', 'Fixture version or currency');
$ownerEmail = 'beneficiary@example.test';
$otherEmail = 'different@example.test';
$stateFile = '/tmp/native_cart_state.json';
$step = $argv[1];
if ($step === 'original-payment') {
    require __DIR__ . '/native_original_payment.php';
    exit;
}

if (in_array($step, ['issue', 'relay-prepare', 'direct-prepare'], true)) {
    foreach (['PS_MAIL_METHOD' => Mail::METHOD_DISABLE, 'PS_GUEST_CHECKOUT_ENABLED' => 1,
        'PS_WEBSERVICE' => 1, 'PS_CART_RULE_FEATURE_ACTIVE' => 1] as $setting => $value) {
        Configuration::updateValue($setting, $value);
    }
    $key = new WebserviceKey();
    $key->key = bin2hex(random_bytes(16));
    $key->description = 'Disposable cart test';
    $key->active = true;
    verify($key->add(), 'Fixture webservice account');
    verify(WebserviceKey::setPermissionForAccount($key->id, ['sav_vouchers' => ['POST' => true]]),
        'Fixture webservice permission');
    $key->associateTo(1);
    $db = Db::getInstance();
    verify($db->executeS('SELECT resource, method FROM ' . _DB_PREFIX_ . 'webservice_permission
        WHERE id_webservice_account=' . (int) $key->id) === [['resource' => 'sav_vouchers', 'method' => 'POST']],
        'Minimal webservice permission');
    $product = createProduct();
    $buyer = createGuest($ownerEmail);
    $order = placeOrder(createCart($context, $buyer, $product, 6));
    $number = (int) Db::getInstance()->getValue('SELECT number FROM ' . _DB_PREFIX_ . 'order_invoice WHERE id_order=' . $order);
    verify($number > 0, 'Native invoice missing');
    $body = ['operation_id' => 'c63a5702-a612-4d08-9eb3-4fefa4795be1', 'invoice_ref' => sprintf('#IN%06d', $number),
        'beneficiary_email' => $ownerEmail, 'amount_cents' => 1990];
    if ($step !== 'issue') {
        umask(0077);
        file_put_contents('/tmp/native_cart_webservice_key', $key->key);
        if ($step === 'direct-prepare') {
            $reader = new WebserviceKey();
            $reader->key = bin2hex(random_bytes(16));
            $reader->description = 'Disposable invoice reader test';
            $reader->active = true;
            verify($reader->add() && $reader->key !== $key->key, 'Distinct invoice reader fixture');
            verify(WebserviceKey::setPermissionForAccount($reader->id, ['order_invoices' => ['GET' => true]]),
                'Minimal invoice reader permission');
            $reader->associateTo(1);
            verify($db->executeS('SELECT resource, method FROM ' . _DB_PREFIX_ . 'webservice_permission
                WHERE id_webservice_account=' . (int) $reader->id) === [['resource' => 'order_invoices', 'method' => 'GET']],
                'Read-only fixture identity');
            file_put_contents('/tmp/native_cart_invoice_key', $reader->key);
        }
        file_put_contents($stateFile, json_encode(['product' => $product, 'owner' => $buyer->id,
            'order' => $order, 'voucher_count' => (int) $db->getValue('SELECT COUNT(*) FROM ' . _DB_PREFIX_ . 'cart_rule')]));
        echo $body['invoice_ref'];
        exit;
    }
    $issued = issueRequest($key->key, $body, 200);
    verify(preg_match('/^[A-Z0-9]{8}$/D', $issued['code']) && $issued === issueRequest($key->key, $body, 200), 'Idempotent issuance');
    $rule = new CartRule(CartRule::getIdByCode($issued['code']));
    $expectedName = 'Compensation SAV – ' . (new Order($order))->reference . ' – Test Fixture';
    foreach (Language::getIDs(false) as $languageId) {
        verify($rule->name[$languageId] === $expectedName, 'Voucher label must identify the order and customer');
    }
    $forged = $body;
    $forged['operation_id'] = 'c63a5702-a612-4d08-9eb3-4fefa4795be4';
    $forged['invoice_ref'] = sprintf('#FA%06d', $number);
    $en = Language::getIdByIso('en');
    $fr = Language::getIdByIso('fr');
    verify(Configuration::updateValue('PS_INVOICE_PREFIX', [$en => '#IN', $fr => '#FR']), 'Change printable French prefix');
    $countRules = static function () {
        return (int) Db::getInstance()->getValue('SELECT COUNT(*) FROM ' . _DB_PREFIX_ . 'cart_rule', false);
    };
    $before = $countRules();
    verify((int) issueRequest($key->key, $forged, 400)['errors'][0]['code'] === 22001,
        'Refuse an unprinted prefix even for the correct invoice number and email');
    verify(Configuration::updateValue('PS_INVOICE_PREFIX', [$en => '#IN', $fr => '#FA']), 'Restore native French prefix');
    verify((int) issueRequest($key->key, $forged, 400)['errors'][0]['code'] === 22001 && $countRules() === $before,
        'No voucher created on refusal or replay');
    $forged['operation_id'] = 'c63a5702-a612-4d08-9eb3-4fefa4795be5';
    verify(!empty(issueRequest($key->key, $forged, 200)['code']), 'Real French invoice on a fresh operation');
    $changed = $body;
    $changed['amount_cents']++;
    verify((int) issueRequest($key->key, $changed, 400)['errors'][0]['code'] === 409, 'Conflicting replay');
    $body['operation_id'] = 'c63a5702-a612-4d08-9eb3-4fefa4795be2';
    $body['beneficiary_email'] = $otherEmail;
    verify((int) issueRequest($key->key, $body, 400)['errors'][0]['code'] === 22001, 'Certified refusal');
    // Make the same invoice and email eligible after the committed refusal.
    $buyer->email = $otherEmail;
    verify($buyer->update(), 'Change fixture email');
    verify((int) issueRequest($key->key, $body, 400)['errors'][0]['code'] === 22001, 'Refusal survived replay');
    $body['operation_id'] = 'c63a5702-a612-4d08-9eb3-4fefa4795be3';
    verify(!empty(issueRequest($key->key, $body, 200)['code']), 'Fresh operation after corrected data');
    $buyer->email = $ownerEmail;
    verify($buyer->update(), 'Restore fixture email');
    file_put_contents($stateFile, json_encode(['code' => $issued['code'], 'product' => $product, 'owner' => $buyer->id]));
    exit;
}

$state = json_decode(file_get_contents($stateFile), true);
if ($step === 'https-verify') {
    [$code, $operation] = [$argv[2], $argv[3]];
    verify(preg_match('/^[A-Z0-9]{8}$/D', $code) && preg_match('/^[a-f0-9-]{36}$/D', $operation),
        'SAV confirmed code and reservation');
    $db = Db::getInstance();
    $row = $db->getRow("SELECT operation_id, root_code FROM " . _DB_PREFIX_ . "sav_voucher");
    verify($row === ['operation_id' => $operation, 'root_code' => $code]
        && (int) $db->getValue('SELECT COUNT(*) FROM ' . _DB_PREFIX_ . 'sav_voucher') === 1,
        'One native issuance for the SAV reservation');
    verify((int) $db->getValue('SELECT COUNT(*) FROM ' . _DB_PREFIX_ . 'cart_rule') === $state['voucher_count'] + 1,
        'One native cart rule');
    $rule = new CartRule(CartRule::getIdByCode($code));
    $expectedName = 'Compensation SAV – ' . (new Order($state['order']))->reference . ' – Test Fixture';
    foreach (Language::getIDs(false) as $languageId) {
        verify($rule->name[$languageId] === $expectedName, 'Voucher label must identify the order and customer');
    }
    $state['code'] = $code;
    file_put_contents($stateFile, json_encode($state));
    exit;
}
$wrongEmail = in_array($step, ['wrong', 'wrong-residual'], true);
$isResidual = in_array($step, ['residual', 'wrong-residual'], true);
$guest = createGuest($wrongEmail ? $otherEmail : $ownerEmail);
verify($guest->is_guest && $guest->id !== $state['owner'], 'Fresh guest identity');
$cart = createCart($context, $guest, $state['product'], $step === 'consume' ? 1 : 6);
$code = $state['code'] . ($isResidual ? '-2' : '');
$rule = new CartRule((int) CartRule::getIdByCode($code));
verify($rule->id > 0, 'Native voucher exists');
$allowed = $rule->checkValidity($context, false, false);
if ($wrongEmail || $step === 'spent') {
    verify($allowed === false, 'Wrong guest or exhausted voucher was accepted');
    exit;
}
verify($allowed === true && $cart->addCartRule((int) $rule->id), 'Eligible guest could not apply voucher');
$after = (int) round(100 * $cart->getOrderTotal(true));
if ($step === 'consume') {
    verify($after === 0 && (int) round(100 * $rule->reduction_amount) === 1990, 'Initial 4 EUR purchase');
    verify((float) $rule->minimum_amount === 0.0 && (int) $rule->quantity_per_user === 1, 'Voucher conditions');
    placeOrder($cart);
    $balance = new CartRule((int) CartRule::getIdByCode($code . '-2'));
    verify($balance->id > 0 && (int) round(100 * $balance->reduction_amount) === 1590, 'Native residual amount');
    verify($balance->date_to === $rule->date_to && (int) $balance->id_customer === (int) $state['owner'], 'Residual beneficiary or expiry');
} else {
    verify($step === 'residual' && $after === 810, '24 EUR less 15.90 EUR residual');
}
