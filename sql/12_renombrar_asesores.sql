-- =====================================================================
-- 12_renombrar_asesores.sql  ·  "Trabajador <Ciudad>" pasa a llamarse "Asesor <Ciudad>"
-- Cambia solo el nombre que se muestra (trabajadores.nombre). No toca el rol, el correo, la contraseña
-- ni ningún préstamo o pago: los comprobantes y los registros ya existentes muestran el nombre nuevo.
-- Re-ejecutable (idempotente): si ya se aplicó, no cambia nada. Se ejecuta UNA vez en Supabase (SQL Editor).
-- =====================================================================
update trabajadores
   set nombre = regexp_replace(nombre, '^Trabajador ', 'Asesor ')
 where rol = 'ASESOR_SEDE'
   and nombre like 'Trabajador %';

-- Comprobación: deben verse Asesor Chiclayo, Asesor Chimbote, Asesor Piura, Asesor Trujillo, Asesor Tumbes
select nombre, email, rol from trabajadores order by nombre;
