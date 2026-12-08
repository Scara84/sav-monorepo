<?php

class CartRule extends CartRuleCore
{
    // PaymentModule copies the original code and appends numeric suffixes for partial use.
    public function savVoucherRootCode()
    {
        // Les reliquats natifs copient la description de la règle initiale.
        if ($this->description === 'savvouchers:compensation'
            && preg_match('/^([A-Z0-9]{8})(?:-[0-9]+)*$/D', (string) $this->code, $parts)) {
            return $parts[1];
        }
        return preg_match('/^(SAV-[A-F0-9]{24})(?:-[0-9]+)*$/D', (string) $this->code, $parts)
            ? $parts[1] : null;
    }

    private function savVoucherBinding($root)
    {
        return Db::getInstance()->getRow(
            'SELECT id_shop,id_customer,is_guest,email_hash,expires_at FROM `' . _DB_PREFIX_
            . "sav_voucher` WHERE root_code='" . pSQL($root) . "'", false
        );
    }

    public function add($autodate = true, $null_values = false)
    {
        $root = $this->savVoucherRootCode();
        if ($root !== null && $this->code !== $root) {
            $binding = $this->savVoucherBinding($root);
            if (!$binding) {
                return false;
            }
            // Native partial use sets id_customer to zero for a guest checkout.
            $this->id_customer = (int) $binding['id_customer'];
            $this->date_to = $binding['expires_at'];
        }
        return parent::add($autodate, $null_values);
    }

    public function checkValidity(Context $context, $alreadyInCart = false, $display_error = true, $check_carrier = true, $useOrderPrices = false)
    {
        $root = $this->savVoucherRootCode();
        if ($root === null) {
            return parent::checkValidity($context, $alreadyInCart, $display_error, $check_carrier, $useOrderPrices);
        }

        $binding = $this->savVoucherBinding($root);
        $customer = (int) $context->cart->id_customer;
        $denied = $display_error ? 'Ce code SAV est indisponible pour ce panier.' : false;
        if (!$binding || !$customer || (int) $context->cart->id_shop !== (int) $binding['id_shop']
            || !(int) $this->quantity || !$this->active || strtotime($binding['expires_at']) < time()
            || (!(int) $binding['is_guest'] && $customer !== (int) $binding['id_customer'])) {
            return $denied;
        }
        $email = Db::getInstance()->getValue('SELECT email FROM `' . _DB_PREFIX_
            . 'customer` WHERE id_customer=' . $customer . ' AND deleted=0', false);
        if (!$email || !hash_equals($binding['email_hash'], hash('sha256', strtolower(trim($email))))) {
            return $denied;
        }

        // PaymentModule creates one order per package and issues a balance only for a single order.
        $packages = $context->cart->getPackageList();
        if (array_sum(array_map('count', $packages)) > 1) {
            return $display_error ? 'Utilisez votre code SAV sur un panier livré en un seul colis pour conserver le solde.' : false;
        }

        // Guest checkouts create a different customer record on the next visit.
        // Match the native id check to this cart only after verifying the original email.
        $original = $this->id_customer;
        try {
            $this->id_customer = $customer;
            return parent::checkValidity($context, $alreadyInCart, $display_error, $check_carrier, $useOrderPrices);
        } finally {
            $this->id_customer = $original;
        }
    }
}
