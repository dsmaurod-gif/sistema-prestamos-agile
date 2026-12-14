# language: es
Característica: Pantalla principal con la cartera de la sede
  Al entrar, el asesor ve en una sola tabla los préstamos de su sede que vencen este mes y los morosos.
  El color del estado indica el vencimiento: amarillo vence hoy, verde esta semana, rojo moroso.
  Hoy es miércoles 10/06/2026: la semana va del lunes 08 al domingo 14.
  Con el calendario de meses se navega por mes y año: cada mes muestra las cuotas que vencen en él y los morosos de hoy.

  Antecedentes:
    Dado que los datos de ejemplo están cargados con fecha del sistema "2026-06-10"

  Escenario: El asesor ve solo la cartera operativa de su sede
    Dado que inicié sesión como "trabajador.trujillo@prestamos.demo"
    Entonces estoy en "/inicio"
    Y en la tabla veo "DNI 70000001" con el color "Vence este mes"
    Y en la tabla veo "DNI 70000006" con el color "Moroso: tiene cuotas vencidas"
    Y no veo el texto "Préstamos vigentes del mes"
    Y no veo el texto "Préstamos morosos"

  Escenario: Colores de los préstamos que vencen hoy y esta semana
    Dado que inicié sesión como "trabajador.trujillo@prestamos.demo"
    Y que el cliente "45678920" tiene un préstamo desembolsado el "2026-05-11"
    Y que el cliente "45678921" tiene un préstamo desembolsado el "2026-05-13"
    Cuando voy a "/inicio"
    Entonces en la tabla veo "DNI 45678920" con el color "Vence hoy"
    Y en la tabla veo "DNI 45678921" con el color "Vence esta semana"

  Escenario: Al pagar la cuota del mes el préstamo sale de la lista y se ve en negro al buscar los pagados
    Dado que inicié sesión como "trabajador.trujillo@prestamos.demo"
    Cuando cobro desde el inicio el préstamo de "DNI 70000001"
    Y elijo la operación "Pago total de lo exigible"
    Y elijo el medio de pago "Efectivo"
    Y registro el pago
    Y abro el comprobante del pago
    Entonces veo el texto "BOLETA DE VENTA ELECTRÓNICA"
    Cuando cierro el comprobante
    Y la tabla ya no muestra "DNI 70000001"
    Cuando elijo en el inicio el estado "Pagados"
    Entonces en la tabla veo "DNI 70000001" con el estado "Pagado"

  Escenario: Una amortización de un moroso lo mantiene en rojo
    Dado que inicié sesión como "trabajador.trujillo@prestamos.demo"
    Cuando cobro desde el inicio el préstamo de "DNI 70000006"
    Y elijo la operación "Amortización parcial"
    Y ingreso el monto "10"
    Y elijo el medio de pago "Efectivo"
    Y registro el pago
    Y abro el comprobante del pago
    Entonces veo el texto "BOLETA DE VENTA ELECTRÓNICA"
    Cuando cierro el comprobante
    Entonces en la tabla veo "DNI 70000006" con el color "Moroso: tiene cuotas vencidas"

  Escenario: El asesor ve todas las sedes por defecto y puede filtrar por una
    Dado que inicié sesión como "asesor@prestamos.demo"
    Entonces en la tabla veo "DNI 70000003" con el color "Moroso: tiene cuotas vencidas"
    Y en la tabla veo "DNI 70000006" con el color "Moroso: tiene cuotas vencidas"
    Cuando elijo en el inicio la sede "Sede Trujillo"
    Entonces en la tabla veo "DNI 70000006" con el color "Moroso: tiene cuotas vencidas"
    Y no veo el texto "DNI 70000003"

  Escenario: Navegar al mes siguiente muestra las cuotas de ese mes sin colores de la semana
    Dado que inicié sesión como "trabajador.trujillo@prestamos.demo"
    Entonces veo el texto "Junio de 2026"
    Cuando abro el calendario de meses
    Y elijo el mes "Jul" en el calendario
    Entonces veo el texto "Julio de 2026"
    Y no veo el texto "Vence hoy"
    Y en la tabla veo "DNI 70000006" con el color "Moroso: tiene cuotas vencidas"
    Cuando abro el calendario de meses
    Y elijo el mes "Jun" en el calendario
    Entonces veo el texto "Junio de 2026"
    Y veo el texto "Vence hoy"

  Escenario: El calendario permite cambiar de año y respeta los límites de navegación
    Dado que inicié sesión como "trabajador.trujillo@prestamos.demo"
    Cuando abro el calendario de meses
    Y elijo el año 2025 en el calendario
    Entonces el mes "May" está deshabilitado en el calendario
    Y el año 2024 no está disponible en el calendario
    Cuando elijo el año 2027 en el calendario
    Y elijo el mes "Mar" en el calendario
    Entonces veo el texto "Marzo de 2027"
    Y no veo el texto "Vence hoy"
    Cuando abro el calendario de meses
    Y elijo el año 2031 en el calendario
    Entonces el mes "Jul" está deshabilitado en el calendario
    Y el año 2032 no está disponible en el calendario
