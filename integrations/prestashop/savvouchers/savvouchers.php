<?php
if (!defined('_PS_VERSION_')) {
    exit;
}

class Savvouchers extends Module
{
    public function __construct()
    {
        $this->name = 'savvouchers';
        $this->version = '1.3.0';
        $this->author = 'SAV';
        $this->tab = 'pricing_promotion';
        $this->ps_versions_compliancy = ['min' => '8.2.0', 'max' => '8.2.99'];
        parent::__construct();
        $this->displayName = 'Compensations SAV';
        $this->description = 'Émission des codes boutique réservés par le SAV.';
    }

    public function install()
    {
        return parent::install()
            && Db::getInstance()->execute('CREATE TABLE IF NOT EXISTS `' . _DB_PREFIX_ . 'sav_voucher` (
                operation_id CHAR(36) NOT NULL PRIMARY KEY,
                fingerprint CHAR(64) NOT NULL,
                issuance_refused TINYINT UNSIGNED NOT NULL DEFAULT 0,
                root_code VARCHAR(40) DEFAULT NULL UNIQUE,
                id_shop INT UNSIGNED NOT NULL,
                id_customer INT UNSIGNED DEFAULT NULL,
                is_guest TINYINT UNSIGNED DEFAULT NULL,
                email_hash CHAR(64) DEFAULT NULL,
                expires_at DATETIME DEFAULT NULL
            ) ENGINE=InnoDB')
            && $this->ensureRefusalColumn()
            && $this->registerHook('addWebserviceResources');
    }

    public function ensureRefusalColumn()
    {
        $table = _DB_PREFIX_ . 'sav_voucher';
        $db = Db::getInstance();
        $columns = $db->executeS("SHOW COLUMNS FROM `$table` WHERE Field='issuance_refused'", true, false);
        return is_array($columns) && ($columns || $db->execute(
            "ALTER TABLE `$table` ADD COLUMN issuance_refused TINYINT UNSIGNED NOT NULL DEFAULT 0"
        ));
    }

    public function hookAddWebserviceResources()
    {
        require_once __DIR__ . '/classes/WebserviceSpecificManagementSavVouchers.php';
        require_once __DIR__ . '/classes/WebserviceSpecificManagementSavOriginalPayments.php';
        return ['sav_vouchers' => [
            'description' => 'Émettre un code de compensation SAV',
            'specific_management' => true,
            'forbidden_method' => ['GET', 'HEAD', 'PUT', 'PATCH', 'DELETE'],
        ], 'sav_original_payments' => [
            'description' => 'Lire le paiement Stripe de la facture',
            'specific_management' => true,
            'forbidden_method' => ['HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
        ]];
    }
}
