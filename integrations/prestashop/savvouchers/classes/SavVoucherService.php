<?php
if (!defined('_PS_VERSION_')) {
    exit;
}

require_once __DIR__ . '/SavPrintedInvoice.php';

class SavVoucherRefusal extends RuntimeException {}

final class SavVoucherService
{
    // Unique marqueur du refus certifié après validation du commit.
    public const NOT_ISSUED = 22001;

    public static function parse($raw)
    {
        $body = is_string($raw) && strlen($raw) <= 2048 ? json_decode($raw, true) : null;
        if (!is_array($body) || count($body) !== 4
            || !is_string($body['operation_id'] ?? null)
            || !preg_match('/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/Di', $body['operation_id'])
            || !is_string($body['invoice_ref'] ?? null)
            || !preg_match('/^#(?:FA|IN)[0-9]{6}$/D', $body['invoice_ref'])
            || !is_string($body['beneficiary_email'] ?? null)
            || !filter_var(trim($body['beneficiary_email']), FILTER_VALIDATE_EMAIL)
            || !is_int($body['amount_cents'] ?? null) || $body['amount_cents'] < 1
            || $body['amount_cents'] > 999999999999) {
            throw new SavVoucherRefusal('Demande de compensation incorrecte.', 400);
        }
        $body['operation_id'] = strtolower($body['operation_id']);
        $body['beneficiary_email'] = strtolower(trim($body['beneficiary_email']));
        return $body;
    }

    private static function write($db, $sql)
    {
        if (!$db->execute($sql)) {
            throw new RuntimeException('Écriture indisponible.');
        }
    }

    public static function issue(array $body, $shop)
    {
        $db = Db::getInstance();
        $table = _DB_PREFIX_ . 'sav_voucher';
        $op = pSQL($body['operation_id']);
        $emailHash = hash('sha256', $body['beneficiary_email']);
        $fingerprint = hash('sha256', implode('|', [$shop, $body['invoice_ref'], $emailHash, $body['amount_cents']]));
        self::write($db, 'START TRANSACTION');
        try {
            // Le conflit sur la clé unique attend le commit de la première émission.
            self::write($db, "INSERT INTO `$table` (operation_id,fingerprint,id_shop)
                VALUES ('$op','$fingerprint',$shop) ON DUPLICATE KEY UPDATE operation_id=operation_id");
            $row = $db->getRow("SELECT fingerprint,root_code,expires_at,issuance_refused FROM `$table` WHERE operation_id='$op'", false);
            if (!$row) {
                throw new RuntimeException('Réservation introuvable.');
            }
            if ($row['fingerprint'] !== $fingerprint) {
                throw new SavVoucherRefusal('Cette opération a déjà un autre bénéficiaire ou montant.', 409);
            }
            if (!$row['issuance_refused'] && $row['root_code'] === null) {
                $number = (int) substr($body['invoice_ref'], 3);
                $matches = $db->executeS('SELECT i.id_order_invoice,o.id_order,o.id_lang,o.reference,o.id_customer,c.firstname,c.lastname,c.email,c.is_guest,o.id_currency,cu.iso_code
                    FROM `' . _DB_PREFIX_ . 'order_invoice` i
                    JOIN `' . _DB_PREFIX_ . 'orders` o ON o.id_order=i.id_order
                    JOIN `' . _DB_PREFIX_ . 'customer` c ON c.id_customer=o.id_customer
                    JOIN `' . _DB_PREFIX_ . 'currency` cu ON cu.id_currency=o.id_currency
                    WHERE i.number=' . $number . ' AND i.number>0 AND o.id_shop=' . $shop . ' LIMIT 2', true, false);
                if ($matches === false) {
                    throw new RuntimeException('Lecture facture indisponible.');
                }
                if (count($matches) !== 1 || strtolower(trim($matches[0]['email'])) !== $body['beneficiary_email']
                    || $matches[0]['iso_code'] !== 'EUR'
                    || !SavPrintedInvoice::matches($matches[0], $shop, $body['invoice_ref'])) {
                    self::write($db, "UPDATE `$table` SET issuance_refused=1 WHERE operation_id='$op'");
                    $row['issuance_refused'] = 1;
                } else {
                    $buyer = $matches[0];
                    $rule = self::createRule($buyer, $body['amount_cents']);
                    $row['root_code'] = $rule->code;
                    $row['expires_at'] = $rule->date_to;
                    self::write($db, "UPDATE `$table` SET root_code='" . pSQL($rule->code)
                        . "',expires_at='" . pSQL($rule->date_to) . "',email_hash='$emailHash',id_customer="
                        . (int) $buyer['id_customer'] . ',is_guest=' . (int) $buyer['is_guest'] . " WHERE operation_id='$op'");
                }
            }
            self::write($db, 'COMMIT');
        } catch (Throwable $e) {
            $db->execute('ROLLBACK');
            throw $e;
        }
        if ($row['issuance_refused']) {
            throw new SavVoucherRefusal('Aucun bon émis pour cette opération.', self::NOT_ISSUED);
        }
        return ['code' => $row['root_code'], 'expires_at' => $row['expires_at']];
    }

    private static function newCode()
    {
        $alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
        for ($attempt = 0; $attempt < 10; ++$attempt) {
            $code = '';
            for ($i = 0; $i < 8; ++$i) {
                $code .= $alphabet[random_int(0, 35)];
            }
            if (!CartRule::getIdByCode($code)) {
                return $code;
            }
        }
        throw new RuntimeException('Code boutique indisponible.');
    }

    private static function createRule($buyer, $amountCents)
    {
        $now = new DateTimeImmutable();
        $expiry = $now->modify('+12 months');
        if ($expiry->format('m') !== $now->format('m')) {
            $expiry = $expiry->modify('-1 day');
        }
        $rule = new CartRule();
        $name = sprintf('Compensation SAV – %s – %s %s', $buyer['reference'], $buyer['firstname'], $buyer['lastname']);
        $rule->name = array_fill_keys(Language::getIDs(false), Tools::substr($name, 0, 254));
        $rule->description = 'savvouchers:compensation';
        $rule->code = self::newCode();
        if ($rule->savVoucherRootCode() !== $rule->code) {
            throw new RuntimeException('Contrôle panier indisponible.');
        }
        $rule->id_customer = (int) $buyer['id_customer'];
        $rule->date_from = $now->format('Y-m-d H:i:s');
        $rule->date_to = $expiry->format('Y-m-d H:i:s');
        $rule->quantity = $rule->quantity_per_user = 1;
        $rule->partial_use = true;
        $rule->minimum_amount = 0;
        $rule->minimum_amount_currency = $rule->reduction_currency = (int) $buyer['id_currency'];
        $rule->reduction_amount = sprintf('%d.%02d', intdiv($amountCents, 100), $amountCents % 100);
        $rule->reduction_tax = true;
        $rule->reduction_product = 0;
        $rule->highlight = false;
        if (!$rule->add()) {
            throw new RuntimeException('Création de la réduction indisponible.');
        }
        return $rule;
    }
}
