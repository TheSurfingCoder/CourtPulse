-- Up migration: Add per-sport preset surfaces to surface_type_enum
-- The create/edit court forms offer typical surfaces for each sport (e.g. sand for
-- beach volleyball, acrylic for tennis). Values follow OpenStreetMap surface=* tags.

DO $$
DECLARE
    new_surface TEXT;
BEGIN
    FOREACH new_surface IN ARRAY ARRAY['acrylic', 'artificial_turf', 'dirt', 'rubber', 'sand']
    LOOP
        IF NOT EXISTS (
            SELECT 1 FROM pg_enum
            WHERE enumlabel = new_surface
            AND enumtypid = (SELECT oid FROM pg_type WHERE typname = 'surface_type_enum')
        ) THEN
            EXECUTE format('ALTER TYPE surface_type_enum ADD VALUE %L', new_surface);
            RAISE NOTICE 'Added % to surface_type_enum', new_surface;
        ELSE
            RAISE NOTICE '% already exists in surface_type_enum', new_surface;
        END IF;
    END LOOP;
END
$$;

-- Down migration (not reversible - PostgreSQL doesn't support removing enum values easily)
-- To rollback, you would need to recreate the type without these values
