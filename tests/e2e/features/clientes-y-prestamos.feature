# language: es
Característica: Registro de clientes y préstamos
  El trabajador registra al cliente, evalúa la solicitud y aprueba el préstamo.

  Antecedentes:
    Dado que los datos de ejemplo están cargados con fecha del sistema "2026-06-10"
    Y que inicié sesión como "trabajador.trujillo@prestamos.demo"

  Escenario: Registrar un cliente nuevo y ver su ficha
    Cuando registro al cliente con DNI "45678912", nombres "Lucía" y apellidos "Paredes Soto"
    Entonces veo el texto "PAREDES SOTO, LUCÍA"
    Y veo el texto "Al día"

  Escenario: Con RENIEC los nombres vienen bloqueados y el cliente queda verificado
    Cuando consulto el DNI "45678920" en RENIEC y registro al cliente "Lucía" "Paredes Soto"
    Entonces veo el texto "PAREDES SOTO, LUCÍA"
    Y veo el texto "Verificada en RENIEC"

  Escenario: Sin servicio de RENIEC el cliente se registra a mano y queda no verificado
    Cuando registro al cliente con DNI "45678921", nombres "Mario" y apellidos "Quispe Rojas"
    Entonces veo el texto "Ingreso manual (no verificada)"

  Escenario: Registrar un cliente con RUC activo y habido
    Cuando registro al cliente con DNI "45678922" y RUC "20601030013" que SUNAT informa "ACTIVO" y "HABIDO"
    Y registro al cliente
    Entonces veo el texto "COMERCIAL DEMO SAC"
    Y veo el texto "20601030013"

  Escenario: Un RUC que no está activo y habido se rechaza
    Cuando registro al cliente con DNI "45678923" y RUC "20601030013" que SUNAT informa "BAJA" y "NO HABIDO"
    Entonces no puedo registrar al cliente

  Escenario: Buscar un cliente por DNI abre su ficha
    Cuando busco al cliente "70000001"
    Entonces veo el texto "RAMIREZ TORRES, CARLOS"

  Escenario: Aprobar un préstamo con fecha de desembolso pasada
    Cuando registro al cliente con DNI "45678913", nombres "Mario" y apellidos "Quispe Rojas"
    Y evalúo un préstamo de "1200" a "6" meses con fecha de desembolso "2026-06-01" para el DNI "45678913"
    Entonces veo el texto "Aprobable"
    Y veo el texto "01/07/2026"
    Cuando apruebo el préstamo con la conformidad del cliente
    Entonces veo el texto "Detalle del préstamo"
    Y veo el texto "QUISPE ROJAS"
    Cuando pulso "Imprimir contrato"
    Entonces veo el texto "Contrato de préstamo y cronograma de pagos"

  Escenario: Un cliente moroso no puede recibir otro préstamo
    Cuando evalúo un préstamo de "500" a "3" meses con fecha de desembolso "2026-06-10" para el DNI "70000006"
    Entonces veo el texto "Rechazado"
    Y veo el texto "El cliente está MOROSO"

  Escenario: No se permite una fecha de desembolso futura
    Cuando evalúo un préstamo de "500" a "3" meses con fecha de desembolso "2026-06-11" para el DNI "70000001"
    Entonces veo el texto "no puede ser futura"

  Escenario: Desde la ficha del cliente, "Nuevo préstamo" llega con el cliente elegido
    Cuando busco al cliente "70000001"
    Y pulso "Nuevo préstamo" en la ficha del cliente
    Entonces veo el texto "Cliente seleccionado"
    Y veo el texto "DNI 70000001"
