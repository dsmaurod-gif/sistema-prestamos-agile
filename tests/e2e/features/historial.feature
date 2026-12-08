# language: es
Característica: Historial de préstamos con filtros
  Desde "Ver más" se consultan los préstamos que no salen en la pantalla principal.

  Antecedentes:
    Dado que los datos de ejemplo están cargados con fecha del sistema "2026-06-10"
    Y que inicié sesión como "trabajador.trujillo@prestamos.demo"
    Y voy a "/prestamos"

  Escenario: Ver la cartera judicial
    Cuando filtro el historial por estado "Judiciales"
    Entonces veo el texto "DNI 70000004"
    Y no veo el texto "DNI 70000001"

  Escenario: Ver los préstamos de otra sede
    Cuando filtro el historial por sede "Sede Piura"
    Entonces veo el texto "DNI 70000003"
    Y no veo el texto "DNI 70000001"

  Escenario: Filtrar por rango de fecha de desembolso
    Cuando filtro el historial con desembolso desde "2030-01-01" hasta "2030-12-31"
    Entonces veo el texto "No hay préstamos que coincidan con los filtros"
