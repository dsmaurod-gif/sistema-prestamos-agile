# language: es
Característica: Transferencias con voucher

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

  Escenario: La transferencia se registra como pago al instante y sale el comprobante con el voucher
    Cuando abro el detalle del préstamo del cliente "70000001"
    Y elijo el medio de pago "Transferencia"
    Y ingreso el número de operación "48291736"
    Y adjunto el voucher de la transferencia
    Y registro la transferencia
    Entonces veo la ventana de confirmación del pago con el medio "Transferencia"
    Cuando acepto la confirmación del pago
    Entonces veo el texto "BOLETA DE VENTA ELECTRÓNICA"
    Y el comprobante muestra el voucher adjunto

  Escenario: El mismo número de operación no se puede registrar dos veces
    Cuando abro el detalle del préstamo del cliente "70000001"
    Y elijo el medio de pago "Transferencia"
    Y ingreso el número de operación "48291736"
    Y adjunto el voucher de la transferencia
    Y registro la transferencia
    Y acepto la confirmación del pago
    Y abro el detalle del préstamo del cliente "70000001"
    Y elijo el medio de pago "Transferencia"
    Y ingreso el número de operación "48291736"
    Y adjunto el voucher de la transferencia
    Y registro la transferencia
    Entonces veo el texto "Ya existe una transferencia registrada"
