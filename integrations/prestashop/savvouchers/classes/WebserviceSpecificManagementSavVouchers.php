<?php
if (!defined('_PS_VERSION_')) {
    exit;
}
require_once __DIR__ . '/SavVoucherService.php';

class WebserviceSpecificManagementSavVouchers implements WebserviceSpecificManagementInterface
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
        try {
            $shops = WebserviceRequest::$shopIDs;
            if ($this->request->method !== 'POST' || rtrim(implode('/', $this->request->urlSegment), '/') !== 'sav_vouchers'
                || count($shops) !== 1) {
                throw new SavVoucherRefusal('Opération non autorisée.', 400);
            }
            $raw = file_get_contents('php://input', false, null, 0, 2049);
            $payload = SavVoucherService::parse($raw);
            if (!method_exists('CartRule', 'savVoucherRootCode')) {
                throw new RuntimeException('Contrôle panier indisponible.');
            }
            $result = SavVoucherService::issue($payload, (int) reset($shops));
            $this->content = json_encode($result, JSON_THROW_ON_ERROR);
            $this->output->setHeaderParams('Content-Type', 'application/json');
        } catch (SavVoucherRefusal $e) {
            // PrestaShop 8.2 only renders a fixed list of HTTP statuses.
            $this->request->setError(400, $e->getMessage(), $e->getCode());
        } catch (Throwable $e) {
            $this->request->setError(503, 'Émission temporairement indisponible.', 202);
        }
    }
}
