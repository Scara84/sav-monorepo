<?php
// Doubles ciblés du contrat HTTP et de la vérification panier, sans boutique ni identifiants.
define('_PS_VERSION_', '8.2.8');
define('_DB_PREFIX_', 'fixture_');
function pSQL($value) { return addslashes($value); }
function check($condition, $case) {
    if (!$condition) {
        throw new RuntimeException($case);
    }
}
class Context { public $cart; }
class FixtureCart {
    public $id_customer = 2;
    public $id_shop = 1;
    public $packages = [11 => [0 => []]];
    public function getPackageList() { return $this->packages; }
}
class Db
{
    public static $binding;
    public static $email;
    public static $queries = [];
    public static $failCommit = false;
    public static $invoiceReads = 0;
    public static $matches = [];
    private $pendingRefusal = false;
    public function executeS($sql, $arrays, $cache) {
        ++self::$invoiceReads;
        return self::$matches;
    }
    public function execute($sql) {
        self::$queries[] = $sql;
        if (str_contains($sql, 'SET issuance_refused=1')) {
            $this->pendingRefusal = true;
        }
        if ($sql === 'COMMIT' && self::$failCommit) {
            return false;
        }
        if ($sql === 'COMMIT' && $this->pendingRefusal) {
            self::$binding['issuance_refused'] = 1;
        }
        return true;
    }
    public static function getInstance() { return new self(); }
    public function getRow($sql, $cache) { return self::$binding; }
    public function getValue($sql, $cache) { return self::$email; }
}
class CartRuleCore
{
    public $code;
    public $description = '';
    public $id_customer = 1;
    public $active = true;
    public $quantity = 1;
    public $date_to;
    public function add($autodate = true, $null_values = false) { return true; }
    public function checkValidity(Context $context, $alreadyInCart = false, $display_error = true, $check_carrier = true, $useOrderPrices = false)
    {
        $allowed = $context->cart->id_customer == $this->id_customer;
        return $display_error ? ($allowed ? false : 'Restriction native') : $allowed;
    }
}
require __DIR__ . '/../savvouchers/classes/SavVoucherService.php';
require __DIR__ . '/../savvouchers/override/classes/CartRule.php';
$valid = [
    'invoice_ref' => '#FA000015', 'operation_id' => '1191d960-85ae-487c-967b-42548d67ccce',
    'amount_cents' => 1220, 'beneficiary_email' => '  Original@example.test ',
];
check(SavVoucherService::parse(json_encode($valid))['beneficiary_email'] === 'original@example.test', 'Adresse normalisée');
foreach ([['amount_cents' => 0], ['amount_cents' => 12.2], ['operation_id' => 'no-uuid'],
          ['invoice_ref' => 'FR001'], ['beneficiary_email' => 'guest'], ['id_customer' => 2]] as $invalid) {
    try {
        SavVoucherService::parse(json_encode(array_merge($valid, $invalid)));
        throw new RuntimeException('Paramètre invalide accepté');
    } catch (SavVoucherRefusal $e) {
        check($e->getCode() === 400, 'Refus format attendu');
    }
}

$request = SavVoucherService::parse(json_encode($valid));
$code = 'SAV-' . str_repeat('A', 24);
$emailHash = hash('sha256', $request['beneficiary_email']);
Db::$binding = [
    'fingerprint' => hash('sha256', "1|#FA000015|$emailHash|1220"),
    'issuance_refused' => 0, 'root_code' => $code, 'expires_at' => '2099-12-01 11:00:00',
];
check(SavVoucherService::issue($request, 1) === ['code' => $code, 'expires_at' => Db::$binding['expires_at']], 'Reprise de la même émission');
check(end(Db::$queries) === 'COMMIT', 'Reprise terminée');
foreach ([['amount_cents' => 999], ['beneficiary_email' => 'other@example.test'], ['invoice_ref' => '#FA000016']] as $conflict) {
    try {
        SavVoucherService::issue(array_merge($request, $conflict), 1);
        throw new RuntimeException('Paramètres contradictoires acceptés');
    } catch (SavVoucherRefusal $e) {
        check($e->getCode() === 409 && end(Db::$queries) === 'ROLLBACK', 'Rejeu contradictoire');
    }
}

Db::$binding['root_code'] = null;
$validBuyer = ['email' => 'original@example.test', 'iso_code' => 'EUR'];
foreach ([[], [$validBuyer, $validBuyer], [array_merge($validBuyer, ['email' => 'wrong@example.test'])],
          [array_merge($validBuyer, ['iso_code' => 'USD'])]] as $mismatch) {
    Db::$binding['issuance_refused'] = 0;
    Db::$matches = $mismatch;
    try {
        SavVoucherService::issue($request, 1);
        throw new RuntimeException('Refus métier attendu');
    } catch (SavVoucherRefusal $e) {
        check($e->getCode() === 22001 && Db::$binding['issuance_refused'] === 1 && end(Db::$queries) === 'COMMIT',
            'La non-émission est certifiée après commit');
    }
    Db::$matches = [$validBuyer];
    $reads = Db::$invoiceReads;
    try {
        SavVoucherService::issue($request, 1);
        throw new RuntimeException('Opération refusée réactivée');
    } catch (SavVoucherRefusal $e) {
        check($e->getCode() === 22001 && Db::$invoiceReads === $reads, 'Refus définitif malgré correction ultérieure');
    }
}
Db::$binding['issuance_refused'] = 0;
foreach ([false, []] as $unconfirmed) {
    Db::$matches = $unconfirmed;
    Db::$failCommit = $unconfirmed !== false;
    try {
        SavVoucherService::issue($request, 1);
        throw new LogicException('Indisponibilité attendue');
    } catch (RuntimeException $e) {
        check(!$e instanceof SavVoucherRefusal && !Db::$binding['issuance_refused']
            && end(Db::$queries) === 'ROLLBACK', 'Erreur technique sans certification');
    }
}
Db::$failCommit = false;
$context = new Context();
$context->cart = new FixtureCart();
$rule = new CartRule();
$root = 'SAV-' . str_repeat('A', 24);
Db::$binding = ['id_customer' => 1, 'is_guest' => 1, 'id_shop' => 1,
    'email_hash' => hash('sha256', 'original@example.test'), 'expires_at' => '2099-12-01 11:00:00'];
foreach ([$root, "$root-2", "$root-3-2"] as $code) {
    $rule->code = $code;
    Db::$email = 'ORIGINAL@example.test';
    check($rule->checkValidity($context, false, false) === true, 'Nouvel invité de même adresse');
    check($rule->id_customer === 1, 'Restriction native restaurée');
    Db::$email = 'different@example.test';
    check($rule->checkValidity($context, true, true) !== false, 'Autre adresse au paiement');
    $context->cart->id_customer = 0;
    check(!$rule->checkValidity($context, false, false), 'Adresse non renseignée');
    $context->cart->id_customer = 2;
}
$rule->id_customer = 0;
$rule->date_to = '2100-01-01 12:00:00';
check($rule->add() && $rule->id_customer === 1 && $rule->date_to === Db::$binding['expires_at'], 'Reliquat natif borné');
Db::$email = 'original@example.test';
Db::$binding['is_guest'] = 0;
check(!$rule->checkValidity($context, false, false), 'Compte d’origine requis pour un client inscrit');
$context->cart->id_customer = 1;
check($rule->checkValidity($context, false, false), 'Compte d’origine accepté');
foreach ([[11 => [[], []]], [11 => [[]], 12 => [[]]]] as $split) {
    $context->cart->packages = $split;
    check(!$rule->checkValidity($context, false, false), 'Panier fractionné refusé');
    check(str_contains($rule->checkValidity($context, true, true), 'un seul colis'), 'Fractionnement tardif expliqué au paiement');
}
$context->cart->packages = [11 => [[]]];
check($rule->checkValidity($context, false, false), 'Panier regroupé accepté');
$context->cart->id_shop = 2;
check(!$rule->checkValidity($context, false, false), 'Autre boutique');
$context->cart->id_shop = 1;
Db::$binding['expires_at'] = '2000-01-01 00:00:00';
check(!$rule->checkValidity($context, true, false), 'Échéance d’origine au paiement');
Db::$binding = false;
check(!$rule->checkValidity($context, false, false) && !$rule->add(), 'Reliquat orphelin refusé');
$rule->code = 'WICAR4W1';
check($rule->savVoucherRootCode() === null && $rule->checkValidity($context, false, false), 'Promotion ordinaire de huit caractères');
$rule->description = 'savvouchers:compensation';
$rule->code = 'WICAR4W1-2';
check($rule->savVoucherRootCode() === 'WICAR4W1' && !$rule->add(), 'Reliquat court orphelin refusé');
$rule->code = 'OTHER';
check($rule->checkValidity($context, false, false), 'Règle ordinaire sans changement');
echo "Contrat de saisie et contrôles du panier et du reliquat réussis.\n";
