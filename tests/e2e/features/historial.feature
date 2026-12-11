# language: es
Característica: Historial de préstamos con filtros
  El historial filtra por estado, sede y rango de fechas. El trabajador ve solo
  su sede; el asesor puede cambiar la sede o ver todas.

  Escenario: Ver la cartera judicial (el asesor ve todas las sedes)
    Dado que los datos de ejemplo están cargados con fecha del sistema "2026-06-10"
    Y que inicié sesión como "asesor@prestamos.demo"
    Y voy a "/prestamos"
    Cuando filtro el historial por estado "Judiciales"
    Entonces veo el texto "DNI 70000004"
    Y no veo el texto "DNI 70000001"

  Escenario: Ver los préstamos de otra sede
    Dado que los datos de ejemplo están cargados con fecha del sistema "2026-06-10"
    Y que inicié sesión como "asesor@prestamos.demo"
    Y voy a "/prestamos"
    Cuando filtro el historial por sede "Sede Piura"
    Entonces veo el texto "DNI 70000003"
    Y no veo el texto "DNI 70000001"

  Escenario: Filtrar por rango de fecha de desembolso
    Dado que los datos de ejemplo están cargados con fecha del sistema "2026-06-10"
    Y que inicié sesión como "trabajador.trujillo@prestamos.demo"
    Y voy a "/prestamos"
    Cuando filtro el historial con desembolso desde "2030-01-01" hasta "2030-12-31"
    Entonces veo el texto "No hay préstamos que coincidan con los filtros"

  Escenario: Un préstamo judicial no permite registrar pagos
    Dado que los datos de ejemplo están cargados con fecha del sistema "2026-06-10"
    Y que inicié sesión como "asesor@prestamos.demo"
    Y voy a "/prestamos"
    Cuando filtro el historial por estado "Judiciales"
    Y abro del historial el préstamo de "DNI 70000004"
    Entonces veo el texto "Cliente judicial: no se permiten pagos de este préstamo."
    Y no veo el texto "Registrar pago"
