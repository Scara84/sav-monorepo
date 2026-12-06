<?php
if (!defined('_PS_VERSION_')) {
    exit;
}

function upgrade_module_1_3_0($module)
{
    return $module->removeOverride('CartRule') && $module->addOverride('CartRule');
}
