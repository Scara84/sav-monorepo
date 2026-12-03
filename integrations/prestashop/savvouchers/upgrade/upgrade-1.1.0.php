<?php
if (!defined('_PS_VERSION_')) {
    exit;
}

function upgrade_module_1_1_0($module)
{
    return $module->ensureRefusalColumn()
        && $module->removeOverride('CartRule')
        && $module->addOverride('CartRule');
}
