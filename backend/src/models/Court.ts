import pool from '../../config/database';
import { DatabaseError, PoolClient } from 'pg';
import * as Sentry from '@sentry/node';
import { DatabaseException, DeadlockException, DuplicateCourtException, LockTimeoutException, OutsideCoverageException, ValidationException } from '../exceptions';
import { setAuditContext } from '../utils/auditContext';
import { CoverageAreaModel } from './CoverageArea';

function isPgError(error: unknown): error is DatabaseError {
    return error instanceof DatabaseError;
}

export interface Court {
    id: number;
    name: string; // Maps to individual_court_name or fallback
    cluster_group_name: string | null; // Maps to facility_name (cluster group name)
    type: string; // Maps to sport
    lat: number; // From centroid
    lng: number; // From centroid
    surface: string; // Maps to surface_type
    is_public: boolean;
    has_lights: boolean | null; // Whether court has lighting for night play
    school: boolean; // True when court name was derived from a school
    cluster_id: string | null; // UUID for clustering
    region: string | null; // Region identifier
    created_at: Date;
    updated_at: Date;
}


export interface CourtInput {
    name: string;
    type: string;
    lat: number;
    lng: number;
    surface: string;
    is_public: boolean;
    has_lights?: boolean | null;
    cluster_group_name?: string | null;
    court_name?: string | null;
    school?: boolean;
    source?: string;
    region?: string;
    created_by?: string | null;
}

const SPORT_TYPES = new Set([
    'basketball',
    'tennis',
    'soccer',
    'volleyball',
    'handball',
    'other',
    'pickleball',
    'american_football',
    'baseball',
    'beachvolleyball'
]);

const SURFACE_TYPES = new Set([
    'asphalt',
    'concrete',
    'wood',
    'synthetic',
    'clay',
    'grass',
    'other'
]);

export function isSportType(value: string): boolean {
    return SPORT_TYPES.has(value);
}

export function isSurfaceType(value: string): boolean {
    return SURFACE_TYPES.has(value);
}

function mapCourtWriteError(error: unknown): never {
    if (isPgError(error) && (error.code === '22P02' || error.code === '22001' || error.code === '22003' || error.code === '23514')) {
        throw new ValidationException('Court data is invalid');
    }
    throw error;
}

export interface ClusterFieldsInput {
    cluster_group_name?: string | null;
}

export class CourtModel {



    static async findById(id: number): Promise<Court | null> {
        const result = await pool.query(`
            SELECT 
                id, 
                COALESCE(individual_court_name, fallback_name, 'Unknown Court') as name,
                COALESCE(facility_name, 'Unknown') as cluster_group_name,
                sport as type, 
                ST_Y(centroid::geometry) as lat,
                ST_X(centroid::geometry) as lng,
                COALESCE(surface_type::text, 'Unknown') as surface, 
                is_public,
                has_lights,
                school,
                cluster_id,
                region,
                created_at, 
                updated_at
            FROM courts 
            WHERE id = $1 AND centroid IS NOT NULL AND deleted_at IS NULL
        `, [id]);
        return result.rows[0] || null;
    }

    static async findByType(type: string): Promise<Court[]> {
        const result = await pool.query(`
            SELECT 
                id, 
                COALESCE(individual_court_name, fallback_name, 'Unknown Court') as name,
                COALESCE(facility_name, 'Unknown') as cluster_group_name,
                sport as type, 
                ST_Y(centroid::geometry) as lat,
                ST_X(centroid::geometry) as lng,
                COALESCE(surface_type::text, 'Unknown') as surface, 
                is_public,
                has_lights,
                school,
                cluster_id,
                region,
                created_at, 
                updated_at
            FROM courts 
            WHERE sport = $1 AND centroid IS NOT NULL AND deleted_at IS NULL
            ORDER BY COALESCE(individual_court_name, fallback_name, 'Unknown Court')
        `, [type]);
        return result.rows;
    }

    static async findNearbyDuplicate(
        client: PoolClient,
        sport: string,
        lat: number,
        lng: number,
        radiusMeters: number = 25
    ): Promise<boolean> {
        const result = await client.query(
            `
            SELECT id
            FROM courts
            WHERE sport = $1
              AND deleted_at IS NULL
              AND centroid IS NOT NULL
              AND ST_DWithin(
                    centroid,
                    ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography,
                    $4
                  )
            LIMIT 1
            `,
            [sport, lng, lat, radiusMeters]
        );
        return result.rows.length > 0;
    }

    static async createCourt(
        courtData: CourtInput,
        auditContext: {
            changed_by_type: string;
            changed_by_id: string;
            changed_by_email?: string;
            changed_by_role?: string;
            change_source?: string;
        },
        userId: string
    ): Promise<Court> {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await setAuditContext(client, auditContext);

            const region = await CoverageAreaModel.findRegionForPoint(courtData.lat, courtData.lng, client);
            if (!region) {
                throw new OutsideCoverageException();
            }

            const court = await this.create(client, {
                ...courtData,
                region,
                created_by: userId
            });
            await client.query(`UPDATE users SET edits_count = edits_count + 1 WHERE id = $1`, [userId]);
            await client.query('COMMIT');
            return court;
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
    }

    static async create(client: PoolClient, courtData: CourtInput): Promise<Court> {
        const { name, type, lat, lng, surface, is_public, has_lights, court_name, region, created_by } = courtData;
        // facility_name is the map label (cluster_group_name). fallback_name is the
        // per-court label that reads and edits already use. individual_court_name is
        // reserved for generated cluster labels like "Court 1" and is constrained to
        // that pattern, so a free-text court name cannot be stored there.
        const fallbackName = court_name && court_name.trim() !== '' ? court_name.trim() : name;
        try {
            if (await this.findNearbyDuplicate(client, type, lat, lng)) {
                throw new DuplicateCourtException();
            }

            const result = await client.query(`
            INSERT INTO courts (facility_name, fallback_name, sport, centroid, surface_type, is_public, has_lights, region, source, created_by)
            VALUES ($1::text, $8::varchar, $2, ST_SetSRID(ST_MakePoint($3, $4), 4326), $5, $6, $7, $9, 'user', $10)
            RETURNING
                id,
                COALESCE(individual_court_name, fallback_name, 'Unknown Court') as name,
                COALESCE(facility_name, 'Unknown') as cluster_group_name,
                sport as type,
                ST_Y(centroid::geometry) as lat,
                ST_X(centroid::geometry) as lng,
                COALESCE(surface_type::text, 'Unknown') as surface, 
                is_public,
                has_lights,
                school,
                cluster_id,
                region,
                created_at, 
                updated_at
        `, [name, type, lng, lat, surface, is_public, has_lights ?? null, fallbackName, region, created_by ?? null]);
            return result.rows[0];
        } catch (error) {
            if (error instanceof DuplicateCourtException) {
                throw error;
            }
            mapCourtWriteError(error);
        }
    }

    static async update(
        id: number,
        courtData: Partial<CourtInput>,
        clusterFields?: ClusterFieldsInput,
        auditContext?: {
            changed_by_type: string;
            changed_by_id: string;
            changed_by_email?: string;
            changed_by_role?: string;
            change_source?: string;
        }
    ): Promise<Court | null> {
        const fields: string[] = [];
        const values: any[] = [];
        let paramCount = 1;
        const sanitizedClusterFields = clusterFields || {};
        const hasClusterFieldUpdates = Object.keys(sanitizedClusterFields).some(
            (key) => (sanitizedClusterFields as any)[key] !== undefined
        );

        // Only update facility_name (AKA cluster_group_name) at the court level
        // if it's NOT also being updated through clusterFields input.
        //
        // ClusterFields is used when the user intends to change shared cluster properties for multiple courts
        // (think: "update the name for all courts in Golden Gate Park"), whereas courtData is for individual court changes.
        // If both are provided, clusterFields always takes precedence for shared fields like cluster_group_name.
        //
        // User Example Flow:
        // 1. User edits a SINGLE court, setting "Cluster/Facility Name" to "Lincoln Park" (courtData.cluster_group_name = "Lincoln Park").
        //    - clusterFields = {} (empty or no cluster_group_name)
        //    - Result: This court's facility_name becomes "Lincoln Park".
        //
        // 2. User selects MULTIPLE courts, then changes "Cluster/Facility Name" in the bulk edit panel to "Golden Gate Courts".
        //    - clusterFields = { cluster_group_name: "Golden Gate Courts" }
        //    - courtData might also have cluster_group_name for each court, but these are ignored for this field.
        //    - Result: All selected courts get facility_name = "Golden Gate Courts", regardless of their individual courtData.
        //
        // 3. User bulk edits, but DOES NOT touch the cluster_group_name field (leaves clusterFields.cluster_group_name undefined).
        //    - Individual courtData values (courtData.cluster_group_name) are respected (if set).
        //    - Only those courts where the user directly changed the field get an update.
        //
        // In summary: Only apply per-court cluster_group_name if NOT also present in clusterFields (i.e. no bulk override).
        if (courtData.cluster_group_name !== undefined && sanitizedClusterFields.cluster_group_name === undefined) {
            const trimmedClusterName = courtData.cluster_group_name && courtData.cluster_group_name.trim() !== '' ? courtData.cluster_group_name.trim() : null;
            fields.push(`facility_name = $${paramCount++}`);
            values.push(trimmedClusterName);
        }

        if (courtData.name !== undefined && courtData.name !== null && courtData.name.trim() !== '') {
            fields.push(`fallback_name = $${paramCount++}`);
            values.push(courtData.name);
        }

        if (courtData.type) {
            fields.push(`sport = $${paramCount++}`);
            values.push(courtData.type);
        }
        if (courtData.lat !== undefined && courtData.lng !== undefined) {
            fields.push(`centroid = ST_SetSRID(ST_MakePoint($${paramCount++}, $${paramCount++}), 4326)`);
            values.push(courtData.lng, courtData.lat);
        }
        if (courtData.surface) {
            // "Unknown" is displayed for NULL values - skip update or set to NULL
            if (courtData.surface === 'Unknown') {
                fields.push(`surface_type = $${paramCount++}`);
                values.push(null);
            } else {
                fields.push(`surface_type = $${paramCount++}`);
                values.push(courtData.surface);
            }
        }
        if (courtData.is_public !== undefined) {
            fields.push(`is_public = $${paramCount++}`);
            values.push(courtData.is_public);
        }
        if (courtData.has_lights !== undefined) {
            fields.push(`has_lights = $${paramCount++}`);
            values.push(courtData.has_lights);
        }
        if (courtData.school !== undefined) {
            fields.push(`school = $${paramCount++}`);
            values.push(courtData.school);
        }

        if (fields.length === 0 && !hasClusterFieldUpdates) return null;

        // Retry configuration for deadlock handling
        const MAX_RETRIES = 3;
        const LOCK_TIMEOUT_MS = 5000; // 5 seconds
        const INITIAL_RETRY_DELAY_MS = 100; // Start with 100ms

        // Helper function to execute the transaction
        const executeTransaction = async (): Promise<Court | null> => {
            const client = await pool.connect();

            try {
                await client.query('BEGIN');
                
                // Set lock timeout to prevent indefinite waits
                await client.query(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT_MS}ms'`);

                if (auditContext) {
                    await setAuditContext(client, auditContext);
                }

                const existingCourtResult = await client.query(`
                    SELECT id, cluster_id, facility_name
                    FROM courts
                    WHERE id = $1 AND deleted_at IS NULL
                    FOR UPDATE
                `, [id]);

                if (existingCourtResult.rows.length === 0) {
                    await client.query('ROLLBACK');
                    return null;
                }

                const existingCourt = existingCourtResult.rows[0];

                if (fields.length > 0) {
                    fields.push(`updated_at = NOW()`);
                    values.push(id);

                    await client.query(`
                        UPDATE courts 
                        SET ${fields.join(', ')}
                        WHERE id = $${paramCount} AND deleted_at IS NULL
                    `, values);
                }

                const clusterAssignments = [];
                const clusterValues = [];
                let clusterParamIndex = 1;

                if (sanitizedClusterFields.cluster_group_name !== undefined) {
                    const newClusterName = sanitizedClusterFields.cluster_group_name && sanitizedClusterFields.cluster_group_name.trim() !== ''
                        ? sanitizedClusterFields.cluster_group_name.trim()
                        : null;
                    clusterAssignments.push(`facility_name = $${clusterParamIndex++}`);
                    clusterValues.push(newClusterName);
                }


                if (clusterAssignments.length > 0) {
                    clusterAssignments.push(`updated_at = NOW()`);

                    let identifierClause = '';
                    if (existingCourt.cluster_id) {
                        // Use cluster_id if available (most reliable, unaffected by facility_name updates)
                        identifierClause = `cluster_id = $${clusterParamIndex}`;
                        clusterValues.push(existingCourt.cluster_id);
                        clusterParamIndex++;
                    } else {
                    // Without cluster_id, we cannot safely identify other courts in the cluster.
                    // Matching by facility_name alone is unsafe because multiple unrelated courts
                    // in different locations can share the same name. Fall back to updating
                    // only this specific court to avoid unintended matches.
                    Sentry.logger.warn('Cluster update fallback: no cluster_id, updating only this court', { courtId: existingCourt.id });
                    identifierClause = `id = $${clusterParamIndex}`;
                        clusterValues.push(existingCourt.id);
                        clusterParamIndex++;
                    }

                    if (identifierClause) {
                        await client.query(`
                            UPDATE courts 
                            SET ${clusterAssignments.join(', ')}
                            WHERE ${identifierClause} AND deleted_at IS NULL
                        `, clusterValues);
                    }
                }

                // Explicitly update the individual court's updated_at if only cluster fields were updated
                // This ensures the court's timestamp reflects any changes, even if it wasn't part of the cluster update
                // We check fields.length === 0 to ensure no per-court update occurred, and clusterAssignments.length > 0
                // to ensure a cluster update did occur
                if (fields.length === 0 && clusterAssignments.length > 0) {
                    await client.query(`
                        UPDATE courts 
                        SET updated_at = NOW()
                        WHERE id = $1 AND deleted_at IS NULL
                    `, [id]);
                }

                await client.query('COMMIT');
                return await this.findById(id);
            } catch (error: unknown) {
                await client.query('ROLLBACK');
                throw error;
            } finally {
                client.release();
            }
        };

        // Retry logic with exponential backoff for deadlocks
        let lastError: unknown = null;
        for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
            try {
                return await executeTransaction();
            } catch (error: unknown) {
                lastError = error;

                // Non-pg errors (programming errors, etc.) propagate immediately
                if (!isPgError(error)) {
                    throw error;
                }

                // Check if it's a deadlock (PostgreSQL error code 40P01) or lock timeout
                const isDeadlock = error.code === '40P01';
                const isLockTimeout = error.message.includes('lock timeout') ||
                                     error.message.includes('timeout') ||
                                     error.code === '55P03';

                if ((isDeadlock || isLockTimeout) && attempt < MAX_RETRIES - 1) {
                    const delay = INITIAL_RETRY_DELAY_MS * Math.pow(2, attempt);
                    Sentry.logger.warn('Court update retrying after database contention', {
                        courtId: id,
                        attempt: attempt + 1,
                        maxRetries: MAX_RETRIES,
                        errorType: isDeadlock ? 'deadlock' : 'lock_timeout',
                        errorCode: error.code,
                        retryDelayMs: delay
                    });

                    await new Promise(resolve => setTimeout(resolve, delay));
                    continue;
                }

                // Attach rich context to the active Sentry scope before rethrowing.
                // setupExpressErrorHandler will capture the exception with this context attached.
                const scope = Sentry.getCurrentScope();
                scope.setTag('operation', 'court_update');
                scope.setTag('court_id', id.toString());
                scope.setContext('database_error', {
                    error_code: error.code,
                    error_message: error.message,
                    is_deadlock: isDeadlock,
                    is_lock_timeout: isLockTimeout,
                    retry_attempts: attempt + 1,
                    max_retries: MAX_RETRIES,
                    court_id: id
                });
                scope.setContext('operation_details', {
                    has_per_court_updates: fields.length > 0,
                    has_cluster_updates: hasClusterFieldUpdates,
                    operation: 'update_court'
                });

                if (isDeadlock || isLockTimeout) {
                    scope.setTag('retry_exhausted', 'true');
                    scope.setTag('error_type', isDeadlock ? 'database_deadlock' : 'database_lock_timeout');
                    scope.setLevel(isDeadlock ? 'error' : 'warning');
                    Sentry.metrics.distribution('db.deadlock.retries', attempt + 1, {
                        attributes: {
                            error_type: isDeadlock ? 'deadlock' : 'lock_timeout',
                            exhausted: String(attempt >= MAX_RETRIES - 1)
                        }
                    });
                    throw isDeadlock
                        ? new DeadlockException('court_update', attempt + 1, error)
                        : new LockTimeoutException('court_update', LOCK_TIMEOUT_MS, error);
                }

                if (isPgError(error) && (error.code === '22P02' || error.code === '22001' || error.code === '22003' || error.code === '23514')) {
                    throw new ValidationException('Court data is invalid');
                }

                throw new DatabaseException('Court update failed', error);
            }
        }

        // This should never be reached, but TypeScript requires it
        if (lastError) {
            throw lastError;
        }
        return null;
    }

    static async delete(
        id: number,
        auditContext: {
            changed_by_type: string;
            changed_by_id: string;
            changed_by_email?: string;
            changed_by_role?: string;
            change_source?: string;
        }
    ): Promise<boolean> {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await setAuditContext(client, auditContext);
            const result = await client.query(
                `
                UPDATE courts
                SET deleted_at = NOW(), updated_at = NOW()
                WHERE id = $1 AND deleted_at IS NULL
                `,
                [id]
            );
            await client.query('COMMIT');
            return (result.rowCount ?? 0) > 0;
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
    }

    static async searchCourts(filters: {
        bbox?: [number, number, number, number];
        sport?: string;
        surface_type?: string;
        is_public?: boolean;
        has_lights?: boolean;
        zoom?: number;
    }): Promise<Court[]> {
        // Build dynamic query with filters
        let query = `
            SELECT
                id, 
                COALESCE(individual_court_name, fallback_name, 'Unknown Court') as name,
                COALESCE(facility_name, 'Unknown') as cluster_group_name,
                sport as type,
                ST_Y(centroid::geometry) as lat, 
                ST_X(centroid::geometry) as lng,  
                COALESCE(surface_type::text, 'Unknown') as surface, 
                is_public,
                has_lights,
                school,
                cluster_id,
                region,
                created_at, 
                updated_at
            FROM courts
            WHERE centroid IS NOT NULL AND deleted_at IS NULL
        `;
        
        const queryParams: any[] = [];
        let paramIndex = 1;
        
        // Add bbox filter (viewport-based query)
        if (filters.bbox && filters.bbox.length === 4) {
            const [west, south, east, north] = filters.bbox;
            query += ` AND ST_Within(centroid::geometry, ST_MakeEnvelope($${paramIndex}, $${paramIndex + 1}, $${paramIndex + 2}, $${paramIndex + 3}, 4326))`;
            queryParams.push(west, south, east, north);
            paramIndex += 4;
        }
        
        // Add sport filter
        if (filters.sport) {
            query += ` AND sport = $${paramIndex}`;
            queryParams.push(filters.sport);
            paramIndex++;
        }
        
        // Add surface_type filter
        if (filters.surface_type) {
            query += ` AND surface_type = $${paramIndex}`;
            queryParams.push(filters.surface_type);
            paramIndex++;
        }
        
        // Add is_public filter
        if (filters.is_public !== undefined) {
            query += ` AND is_public = $${paramIndex}`;
            queryParams.push(filters.is_public);
            paramIndex++;
        }
        
        // Add has_lights filter
        if (filters.has_lights !== undefined) {
            query += ` AND has_lights = $${paramIndex}`;
            queryParams.push(filters.has_lights);
            paramIndex++;
        }
        
        query += ` ORDER BY created_at DESC`;
        
        // Add zoom-based limit (optional performance optimization)
        if (filters.zoom && filters.zoom > 15) {
            // For very high zoom levels, limit results to prevent overload
            query += ` LIMIT 1000`;
        }
        
        // Custom span: names the DB operation in the trace waterfall and captures
        // the filters as attributes so you can filter slow traces by sport/zoom in
        // Sentry Performance without having to read raw SQL.
        const result = await Sentry.startSpan(
            {
                name: 'db.courts.search',
                op: 'db.query',
                attributes: {
                    'db.system': 'postgresql',
                    sport: filters.sport ?? 'any',
                    has_bbox: String(!!filters.bbox),
                    zoom: filters.zoom ? String(Math.floor(filters.zoom)) : 'none',
                },
            },
            () => pool.query(query, queryParams)
        );
        return result.rows;
    }

    static async getMetadata(): Promise<{ sports: string[]; surfaceTypes: string[] }> {
        const sportsResult = await pool.query(`SELECT DISTINCT sport FROM courts WHERE deleted_at IS NULL ORDER BY sport`);
        // Use COALESCE to convert NULL to 'Unknown', matching how courts are displayed
        const surfaceTypesResult = await pool.query(`SELECT DISTINCT COALESCE(surface_type::text, 'Unknown') as surface_type FROM courts WHERE deleted_at IS NULL ORDER BY surface_type`);
        
        return {
            sports: sportsResult.rows.map(row => row.sport),
            surfaceTypes: surfaceTypesResult.rows.map(row => row.surface_type)
        };
    }

}