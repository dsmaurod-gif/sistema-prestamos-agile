# language: es
Característica: Inicio y cierre de sesión
  Solo los trabajadores registrados entran al sistema.

  Escenario: Credenciales incorrectas
    Dado que abro la página de inicio de sesión
    Cuando ingreso con "trabajador.trujillo@prestamos.demo" y la contraseña "incorrecta"
    Entonces veo el texto "Usuario o contraseña incorrectos"

  Escenario: Ingreso correcto y cierre de sesión
    Dado que inicié sesión como "trabajador.trujillo@prestamos.demo"
    Entonces veo el texto "Trabajador Trujillo"
    Y veo el texto "Sede Trujillo"
    Cuando cierro la sesión
    Entonces estoy en la página de inicio de sesión
