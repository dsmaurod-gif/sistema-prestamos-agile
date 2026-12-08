# language: es
Característica: Pantalla principal con la cartera de la sede
  Al entrar, el trabajador ve los préstamos de su sede que vencen este mes y los morosos.
  Hoy es miércoles 10/06/2026: la semana va del lunes 08 al domingo 14.

  Antecedentes:
    Dado que los datos de ejemplo están cargados con fecha del sistema "2026-06-10"

  Escenario: El trabajador ve solo la cartera operativa de su sede
    Dado que inicié sesión como "trabajador.trujillo@prestamos.demo"
    Entonces estoy en "/inicio"
    Y en el bloque "Préstamos vigentes del mes" veo "DNI 70000001" con la etiqueta "Este mes"
    Y en el bloque "Préstamos morosos" veo "DNI 70000006" con la etiqueta "Moroso"
    Y no veo el texto "DNI 70000003"
    Y no veo el texto "DNI 70000004"
    Y no veo el texto "Todas las sedes"

  Escenario: Colores de los préstamos que vencen hoy y esta semana
    Dado que inicié sesión como "trabajador.trujillo@prestamos.demo"
    Y que el cliente "45678920" tiene un préstamo desembolsado el "2026-05-11"
    Y que el cliente "45678921" tiene un préstamo desembolsado el "2026-05-13"
    Cuando voy a "/inicio"
    Entonces en el bloque "Préstamos vigentes del mes" veo "DNI 45678920" con la etiqueta "Vence hoy"
    Y en el bloque "Préstamos vigentes del mes" veo "DNI 45678921" con la etiqueta "Esta semana"

  Escenario: Al pagar la cuota del mes la fila pasa a negro y luego sale de la vista
    Dado que inicié sesión como "trabajador.trujillo@prestamos.demo"
    Cuando cobro desde el inicio el préstamo de "DNI 70000001"
    Y elijo la operación "Pago total de lo exigible"
    Y elijo el medio de pago "Efectivo"
    Y registro el pago
    Entonces en el bloque "Préstamos vigentes del mes" veo "DNI 70000001" con la etiqueta "Pago aplicado"
    Y veo el texto "Comprobante de pago"
    Y al rato el bloque "Préstamos vigentes del mes" ya no muestra "DNI 70000001"

  Escenario: Una amortización de un moroso lo mantiene en rojo
    Dado que inicié sesión como "trabajador.trujillo@prestamos.demo"
    Cuando cobro desde el inicio el préstamo de "DNI 70000006"
    Y elijo la operación "Amortización parcial"
    Y ingreso el monto "10"
    Y elijo el medio de pago "Transferencia"
    Y registro el pago
    Entonces veo el texto "Comprobante de pago"
    Y en el bloque "Préstamos morosos" veo "DNI 70000006" con la etiqueta "Moroso"

  Escenario: El asesor puede ver la cartera de todas las sedes
    Dado que inicié sesión como "asesor@prestamos.demo"
    Entonces no veo el texto "DNI 70000003"
    Cuando elijo en el inicio la sede "Todas las sedes"
    Entonces en el bloque "Préstamos morosos" veo "DNI 70000003" con la etiqueta "Moroso"
    Y en el bloque "Préstamos morosos" veo "DNI 70000006" con la etiqueta "Moroso"
    Y no veo el texto "DNI 70000004"

  Escenario: "Ver más" lleva al historial de préstamos
    Dado que inicié sesión como "trabajador.trujillo@prestamos.demo"
    Cuando pulso "Ver más"
    Entonces estoy en "/prestamos"
