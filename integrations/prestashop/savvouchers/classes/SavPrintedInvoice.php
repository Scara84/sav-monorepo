<?php
if (!defined('_PS_VERSION_')) {
    exit;
}

final class SavPrintedInvoice
{
    public static function matches(array $row, $shop, $reference)
    {
        $invoice = new OrderInvoice((int) $row['id_order_invoice']);
        if (!Validate::isLoadedObject($invoice) || (int) $invoice->id_order !== (int) $row['id_order']) {
            throw new RuntimeException('Facture modifiée pendant la lecture.');
        }
        // The same PDF may be rendered in French and English. Include the order's
        // original language if it has since been disabled in this shop.
        $languages = Language::getLanguages(true, $shop, true);
        $languages[] = (int) $row['id_lang'];
        foreach (array_unique($languages) as $language) {
            if ($invoice->getInvoiceNumberFormatted((int) $language, $shop) === $reference) {
                return true;
            }
        }
        return false;
    }
}
