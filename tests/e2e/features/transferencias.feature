# language: es
Característica: Transferencias con voucher y confirmación

  Antecedentes:
    Dado que los datos de ejemplo están cargados con fecha del sistema "2026-06-10"
    Y que inicié sesión como "trabajador.trujillo@prestamos.demo"

  Escenario: Una transferencia sin voucher no se puede registrar
    Cuando abro el detalle del préstamo del cliente "70000001"
    Y elijo el medio de pago "Transferencia"
    Y ingreso el número de operación "48291736"
    Entonces veo el texto "Adjunte el voucher"
    Y el botón de registrar la transferencia está deshabilitado

  Escenario: Un archivo que no es imagen ni PDF se rechaza
    Cuando abro el detalle del préstamo del cliente "70000001"
    Y elijo el medio de pago "Transferencia"
    Y adjunto un archivo que no es un voucher
    Entonces veo el texto "debe ser una imagen JPG o PNG, o un PDF"

  Escenario: Se registra pendiente y el asesor la confirma: sale el comprobante con el voucher
    Cuando abro el detalle del préstamo del cliente "70000001"
    Y elijo el medio de pago "Transferencia"
    Y ingreso el número de operación "48291736"
    Y adjunto el voucher de la transferencia
    Y registro la transferencia
    Entonces veo el texto "PENDIENTE de confirmación"
    Cuando abro la lista de transferencias
    Entonces en la lista hay una transferencia "Pendiente" por el número "48291736"
    Cuando cierro la sesión
    Dado que inicié sesión como "asesor@prestamos.demo"
    Y abro la lista de transferencias
    Y confirmo la primera transferencia pendiente
    Entonces veo el texto "BOLETA DE VENTA ELECTRÓNICA"
    Y el comprobante muestra el voucher adjunto

  Escenario: El asesor puede rechazar una transferencia con un motivo
    Cuando abro el detalle del préstamo del cliente "70000001"
    Y elijo el medio de pago "Transferencia"
    Y ingreso el número de operación "55443322"
    Y adjunto el voucher de la transferencia
    Y registro la transferencia
    Entonces veo el texto "PENDIENTE de confirmación"
    Cuando abro la lista de transferencias
    Y cierro la sesión
    Dado que inicié sesión como "asesor@prestamos.demo"
    Y abro la lista de transferencias
    Y rechazo la primera transferencia pendiente con el motivo "No figura en el estado de cuenta"
    Y abro el filtro de rechazadas
    Entonces en la lista hay una transferencia "Rechazado" por el número "55443322"
