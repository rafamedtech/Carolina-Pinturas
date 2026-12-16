-- «Cambiar usuario»: registra la cuenta real cuando el administrador general opera como otro
-- perfil. NULL en cambios hechos sin suplantación. Columna aditiva; audit_events sigue siendo
-- de solo inserción. CVRTRANSPORT no lee esta tabla (contrato tests/contracts/cvr-carolina.json sin cambios).
--
-- Rollback (después de revertir el código que la escribe; pierde el dato):
--   ALTER TABLE public.audit_events DROP COLUMN switched_from_id;
ALTER TABLE public.audit_events ADD COLUMN switched_from_id UUID;
