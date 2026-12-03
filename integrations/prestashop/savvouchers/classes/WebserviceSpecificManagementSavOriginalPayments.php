<?php
if (!defined('_PS_VERSION_')) {
    exit;
}

require_once __DIR__ . '/SavPrintedInvoice.php';

class WebserviceSpecificManagementSavOriginalPayments implements WebserviceSpecificManagementInterface
{
    private $request;
    private $output;
    private $content = '';

    public function setObjectOutput(WebserviceOutputBuilder $obj) { $this->output = $obj; }
    public function getObjectOutput() { return $this->output; }
    public function setWsObject(WebserviceRequest $obj) { $this->request = $obj; }
    public function getWsObject() { return $this->request; }
    public function getContent() { return $this->content; }

    public function manage()
    {
        $shops = WebserviceRequest::$shopIDs;
        $path = rtrim(implode('/', $this->request->urlSegment), '/');
        if ($this->request->method !== 'GET' || count($shops) !== 1
            || !preg_match('~^sav_original_payments/((?:IN|FA)([0-9]{6}))$~D', $path, $parts)) {
            $this->request->setError(400, 'Lecture de paiement incorrecte.', 400);
            return;
        }
        try {
            $shop = (int) reset($shops);
            $reference = '#' . $parts[1];
            $matches = $this->findPayments((int) $parts[2], $shop);
            if (count($matches) > 1 || ($matches && ($matches[0]['shared_payment'] || $matches[0]['duplicate_transaction']))) {
                $this->request->setError(400, 'La facture ne désigne pas un paiement unique.', 23002);
                return;
            }
            $payment = $matches ? $this->project($matches[0], $reference) : null;
            if ($payment === null || !SavPrintedInvoice::matches($matches[0], $shop, $reference)) {
                $this->request->setError(400, 'Aucun paiement Stripe encaissé concordant.', 23001);
                return;
            }
            $this->content = json_encode($payment, JSON_THROW_ON_ERROR);
            $this->output->setHeaderParams('Content-Type', 'application/json');
        } catch (Throwable $e) {
            $this->request->setError(503, 'Lecture du paiement temporairement indisponible.', 203);
        }
    }

    private function findPayments($number, $shop)
    {
        $p = _DB_PREFIX_;
        // Start with the invoice. Retain missing/inconsistent links, including when a
        // second invoice has the same number. Never pick a payment by order reference alone.
        $rows = Db::getInstance()->executeS("
            SELECT i.id_order_invoice, o.id_order, o.id_lang, o.id_cart, o.module, o.reference, c.email,
                   link.id_order AS linked_order, pay.order_reference, pay.payment_method,
                   pay.transaction_id, pay.amount, o.id_currency AS order_currency,
                   pay.id_currency AS payment_currency, cur.iso_code,
                   EXISTS (SELECT 1 FROM `{$p}order_invoice_payment` other_link
                            WHERE other_link.id_order_payment = pay.id_order_payment
                              AND other_link.id_order_invoice <> i.id_order_invoice) AS shared_payment,
                   EXISTS (SELECT 1 FROM `{$p}order_payment` other_pay
                            WHERE other_pay.transaction_id = pay.transaction_id AND pay.transaction_id <> ''
                              AND other_pay.id_order_payment <> pay.id_order_payment) AS duplicate_transaction
              FROM `{$p}order_invoice` i
              JOIN `{$p}orders` o ON o.id_order = i.id_order
              LEFT JOIN `{$p}customer` c ON c.id_customer = o.id_customer
              LEFT JOIN `{$p}order_invoice_payment` link ON link.id_order_invoice = i.id_order_invoice
              LEFT JOIN `{$p}order_payment` pay ON pay.id_order_payment = link.id_order_payment
              LEFT JOIN `{$p}currency` cur ON cur.id_currency = pay.id_currency
             WHERE i.number = $number AND i.number > 0 AND o.id_shop = $shop
             LIMIT 2", true, false);
        if (!is_array($rows)) {
            throw new RuntimeException('Lecture impossible.');
        }
        return $rows;
    }

    private function project(array $row, $reference)
    {
        $transaction = (string) $row['transaction_id'];
        // stripe_official writes its charge id. Ciklik gives this exact payment
        // label only to StripeCreditCard, recording paid_transaction_id in the native row.
        $isStripe = ($row['module'] === 'stripe_official' && preg_match('/^ch_[a-zA-Z0-9]+$/D', $transaction))
            || ($row['module'] === 'ciklik' && $row['payment_method'] === 'Stripe (Ciklik)'
                && preg_match('/^(?:ch|pi)_[a-zA-Z0-9]+$/D', $transaction));
        $email = strtolower(trim((string) $row['email']));
        if (!$isStripe || !$row['linked_order'] || $row['linked_order'] !== $row['id_order']
            || !$row['reference'] || $row['order_reference'] !== $row['reference']
            || $row['payment_currency'] !== $row['order_currency'] || $row['iso_code'] !== 'EUR'
            || (int) $row['id_cart'] <= 0 || !filter_var($email, FILTER_VALIDATE_EMAIL)
            || !preg_match('/^([0-9]+)\.([0-9]{2})0{4}$/D', (string) $row['amount'], $amount)) {
            return null;
        }
        $cents = (int) ($amount[1] . $amount[2]);
        if ($cents <= 0 || $cents > 9007199254740991) {
            return null;
        }
        return [
            'invoice_ref' => $reference, 'invoice_id' => (int) $row['id_order_invoice'],
            'order_id' => (int) $row['id_order'], 'order_reference' => $row['reference'],
            'cart_id' => (int) $row['id_cart'], 'beneficiary_email_sha256' => hash('sha256', $email),
            'paid_amount_cents' => $cents, 'currency' => $row['iso_code'], 'payment_id' => $transaction,
        ];
    }
}
