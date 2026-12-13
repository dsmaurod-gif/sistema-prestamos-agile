# language: es
Característica: Registro de pagos y comprobante
  El trabajador cobra una cuota o una deuda atrasada y entrega el comprobante al cliente.

  Antecedentes:
    Dado que los datos de ejemplo están cargados con fecha del sistema "2026-06-10"
    Y que inicié sesión como "trabajador.trujillo@prestamos.demo"

  Escenario: Amortización parcial de una deuda atrasada con Yape
    Cuando abro el detalle del préstamo del cliente "70000006"
    Y elijo la operación "Amortización parcial"
    Y ingreso el monto "20"
    Y elijo el medio de pago "Yape"
    Y registro el pago
    Entonces veo la ventana de confirmación del pago con el medio "Yape"
    Cuando acepto la confirmación del pago
    Entonces veo el texto "BOLETA DE VENTA ELECTRÓNICA"
    Y veo el texto "Amortización"
    Y veo el texto "Yape"
    Y veo el texto "Asesor Trujillo"
    Y veo el texto "70000006"
    Y veo el texto "Saldo pendiente"
    Y veo el texto "Mora congelada hasta 30/06/2026"

  Escenario: Pago total de la cuota exigible en efectivo
    Cuando abro el detalle del préstamo del cliente "70000001"
    Y elijo la operación "Pago total de lo exigible"
    Y elijo el medio de pago "Efectivo"
    Y registro el pago
    Entonces veo la ventana de confirmación del pago con el medio "Efectivo"
    Cuando acepto la confirmación del pago
    Entonces veo el texto "BOLETA DE VENTA ELECTRÓNICA"
    Y veo el texto "Pago total"
    Y veo el texto "Efectivo"

  Escenario: Un pago por transferencia también muestra la ventana de confirmación
    Cuando abro el detalle del préstamo del cliente "70000001"
    Y elijo la operación "Pago total de lo exigible"
    Y elijo el medio de pago "Transferencia"
    Y registro el pago
    Entonces veo la ventana de confirmación del pago con el medio "Transferencia"

  Escenario: El medio de pago es obligatorio
    Cuando abro el detalle del préstamo del cliente "70000001"
    Entonces veo el texto "Seleccione el medio de pago"
    Y el botón "Registrar pago" está deshabilitado

  Escenario: Un préstamo con cuotas vencidas avisa que debe cancelar sus deudas
    Cuando abro el detalle del préstamo del cliente "70000006"
    Entonces veo el texto "Debes cancelar tus deudas"
