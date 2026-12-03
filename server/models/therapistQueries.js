const { query, getClient } = require('../config/db');
const bcrypt = require('bcryptjs');

// Función helper para generar slug desde nombre
const generateSlug = (name) => {
    return name
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '') // Eliminar acentos
        .replace(/[^a-z0-9\s-]/g, '') // Eliminar caracteres especiales
        .replace(/\s+/g, '-') // Espacios a guiones
        .replace(/-+/g, '-') // Múltiples guiones a uno
        .trim();
};

// Obtener todos los terapeutas activos
const getAllTherapists = async () => {
    const result = await query(`
    SELECT 
      t.*,
      COALESCE(json_agg(DISTINCT s.name) FILTER (WHERE s.name IS NOT NULL), '[]') as specializations,
      COALESCE(json_agg(DISTINCT l.name) FILTER (WHERE l.name IS NOT NULL), '[]') as languages,
      COALESCE(json_agg(DISTINCT st.display_name) FILTER (WHERE st.display_name IS NOT NULL), '[]') as session_types,
      COALESCE(json_agg(DISTINCT jsonb_build_object('degree', e.degree, 'university', e.university, 'year', e.year)) FILTER (WHERE e.degree IS NOT NULL), '[]') as education
    FROM therapists t
    LEFT JOIN therapist_specializations ts ON t.id = ts.therapist_id
    LEFT JOIN specializations s ON ts.specialization_id = s.id
    LEFT JOIN therapist_languages tl ON t.id = tl.therapist_id
    LEFT JOIN languages l ON tl.language_id = l.id
    LEFT JOIN therapist_session_types tst ON t.id = tst.therapist_id
    LEFT JOIN session_types st ON tst.session_type_id = st.id
    LEFT JOIN education e ON t.id = e.therapist_id
    WHERE t.is_active = true
    GROUP BY t.id
    ORDER BY t.id ASC
  `);
    return result.rows;
};

// Obtener terapeuta por ID
const getTherapistById = async (id) => {
    const result = await query(`
    SELECT 
      t.*,
      COALESCE(json_agg(DISTINCT s.name) FILTER (WHERE s.name IS NOT NULL), '[]') as specializations,
      COALESCE(json_agg(DISTINCT l.name) FILTER (WHERE l.name IS NOT NULL), '[]') as languages,
      COALESCE(json_agg(DISTINCT st.display_name) FILTER (WHERE st.display_name IS NOT NULL), '[]') as session_types,
      COALESCE(json_agg(DISTINCT jsonb_build_object('degree', e.degree, 'university', e.university, 'year', e.year)) FILTER (WHERE e.degree IS NOT NULL), '[]') as education
    FROM therapists t
    LEFT JOIN therapist_specializations ts ON t.id = ts.therapist_id
    LEFT JOIN specializations s ON ts.specialization_id = s.id
    LEFT JOIN therapist_languages tl ON t.id = tl.therapist_id
    LEFT JOIN languages l ON tl.language_id = l.id
    LEFT JOIN therapist_session_types tst ON t.id = tst.therapist_id
    LEFT JOIN session_types st ON tst.session_type_id = st.id
    LEFT JOIN education e ON t.id = e.therapist_id
    WHERE t.id = $1
    GROUP BY t.id
  `, [id]);
    return result.rows[0];
};

// Obtener terapeuta por slug
const getTherapistBySlug = async (slug) => {
    const result = await query(`
    SELECT 
      t.*,
      COALESCE(json_agg(DISTINCT s.name) FILTER (WHERE s.name IS NOT NULL), '[]') as specializations,
      COALESCE(json_agg(DISTINCT l.name) FILTER (WHERE l.name IS NOT NULL), '[]') as languages,
      COALESCE(json_agg(DISTINCT st.display_name) FILTER (WHERE st.display_name IS NOT NULL), '[]') as session_types,
      COALESCE(json_agg(DISTINCT jsonb_build_object('degree', e.degree, 'university', e.university, 'year', e.year)) FILTER (WHERE e.degree IS NOT NULL), '[]') as education
    FROM therapists t
    LEFT JOIN therapist_specializations ts ON t.id = ts.therapist_id
    LEFT JOIN specializations s ON ts.specialization_id = s.id
    LEFT JOIN therapist_languages tl ON t.id = tl.therapist_id
    LEFT JOIN languages l ON tl.language_id = l.id
    LEFT JOIN therapist_session_types tst ON t.id = tst.therapist_id
    LEFT JOIN session_types st ON tst.session_type_id = st.id
    LEFT JOIN education e ON t.id = e.therapist_id
    WHERE t.slug = $1
    GROUP BY t.id
  `, [slug]);
    return result.rows[0];
};

// Crear terapeuta con relaciones
const createTherapist = async (therapistData) => {
    const client = await getClient();

    try {
        await client.query('BEGIN');

        // Generar slug si no viene
        const slug = therapistData.slug || generateSlug(therapistData.full_name);

        // Insertar terapeuta
        const therapistResult = await client.query(`
      INSERT INTO therapists (full_name, bio, experience, photo, slug, meta_title, meta_description, methodology, license_number, label, calendar_color_id, calendar_alias)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
      RETURNING *
    `, [
            therapistData.full_name,
            therapistData.bio || '',
            therapistData.experience || 0,
            therapistData.photo || '',
            slug,
            therapistData.full_name,
            therapistData.bio ? therapistData.bio.substring(0, 280) : '',
            therapistData.methodology || '',
            therapistData.license_number || '',
            therapistData.label || '',
            therapistData.calendar_color_id || null,
            therapistData.calendar_alias || null
        ]);


        const therapist = therapistResult.rows[0];

        // Insertar especialidades
        if (therapistData.specializations && therapistData.specializations.length > 0) {
            for (const spec of therapistData.specializations) {
                const specResult = await client.query(
                    'SELECT id FROM specializations WHERE name = $1',
                    [spec]
                );

                if (specResult.rows.length > 0) {
                    await client.query(
                        'INSERT INTO therapist_specializations (therapist_id, specialization_id) VALUES ($1, $2)',
                        [therapist.id, specResult.rows[0].id]
                    );
                }
            }
        }

        // Insertar idiomas
        if (therapistData.languages && therapistData.languages.length > 0) {
            for (const lang of therapistData.languages) {
                const langResult = await client.query(
                    'SELECT id FROM languages WHERE name = $1',
                    [lang]
                );

                if (langResult.rows.length > 0) {
                    await client.query(
                        'INSERT INTO therapist_languages (therapist_id, language_id) VALUES ($1, $2)',
                        [therapist.id, langResult.rows[0].id]
                    );
                }
            }
        }

        // Insertar tipos de sesión
        if (therapistData.session_types && therapistData.session_types.length > 0) {
            for (const sessionType of therapistData.session_types) {
                const stResult = await client.query(
                    'SELECT id FROM session_types WHERE display_name = $1',
                    [sessionType]
                );

                if (stResult.rows.length > 0) {
                    await client.query(
                        'INSERT INTO therapist_session_types (therapist_id, session_type_id) VALUES ($1, $2)',
                        [therapist.id, stResult.rows[0].id]
                    );
                }
            }
        }

        // Insertar educación
        if (therapistData.education && therapistData.education.length > 0) {
            for (const edu of therapistData.education) {
                await client.query(
                    'INSERT INTO education (therapist_id, degree, university, year) VALUES ($1, $2, $3, $4)',
                    [therapist.id, edu.degree, edu.university, edu.year]
                );
            }
        }

        await client.query('COMMIT');
        return await getTherapistById(therapist.id);

    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
};

// Crear terapeuta y usuario atómicamente
const createTherapistWithAccount = async (therapistData, userData) => {
    const client = await getClient();

    try {
        await client.query('BEGIN');

        // 1. Crear Terapeuta
        const slug = therapistData.slug || generateSlug(therapistData.full_name);

        const therapistResult = await client.query(`
      INSERT INTO therapists(full_name, bio, experience, photo, slug, meta_title, meta_description, methodology, license_number, label, calendar_color_id, calendar_alias, is_active)
        VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, false)
        RETURNING *
            `, [
            therapistData.full_name,
            therapistData.bio || '',
            therapistData.experience || 0,
            therapistData.photo || '',
            slug,
            therapistData.full_name,
            therapistData.bio ? therapistData.bio.substring(0, 280) : '',
            therapistData.methodology || '',
            therapistData.license_number || '',
            therapistData.label || '',
            therapistData.calendar_color_id || null,
            therapistData.calendar_alias || null
        ]);

        const therapist = therapistResult.rows[0];

        // 2. Crear Usuario
        // Verificar si existe email
        const userCheck = await client.query('SELECT id FROM users WHERE email = $1', [userData.email]);
        if (userCheck.rows.length > 0) {
            throw new Error('El email ya está registrado');
        }

        const hashedPassword = await bcrypt.hash(userData.password, 10);

        await client.query(`
            INSERT INTO users(username, email, password, role, is_active, therapist_id)
        VALUES($1, $2, $3, $4, true, $5)
            `, [
            userData.username || therapist.slug.replace(/-/g, ''), // Default username if not provided
            userData.email,
            hashedPassword,
            'therapist',
            therapist.id
        ]);

        // 3. Crear entrada básica en billing_data
        await client.query(`
            INSERT INTO therapist_billing_data(therapist_id, full_name)
        VALUES($1, $2)
            ON CONFLICT(therapist_id) DO NOTHING
        `, [therapist.id, therapist.full_name]);

        await client.query('COMMIT');
        return await getTherapistById(therapist.id);

    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
};

// Actualizar terapeuta
const updateTherapist = async (id, updates) => {
    const client = await getClient();

    try {
        await client.query('BEGIN');

        // Actualizar datos básicos del terapeuta
        const fields = [];
        const values = [];
        let paramCount = 1;

        const allowedFields = ['full_name', 'bio', 'experience', 'photo', 'slug', 'meta_title', 'meta_description', 'is_active', 'methodology', 'license_number', 'label', 'calendar_color_id', 'calendar_alias'];

        allowedFields.forEach(field => {
            if (updates[field] !== undefined) {
                fields.push(`${field} = $${paramCount} `);
                values.push(updates[field]);
                paramCount++;
            }
        });

        if (fields.length > 0) {
            values.push(id);
            await client.query(
                `UPDATE therapists SET ${fields.join(', ')}, updated_at = NOW() WHERE id = $${paramCount} `,
                values
            );
        }

        // Actualizar especialidades si se proporcionan
        if (updates.specializations) {
            await client.query('DELETE FROM therapist_specializations WHERE therapist_id = $1', [id]);

            for (const spec of updates.specializations) {
                const specResult = await client.query('SELECT id FROM specializations WHERE name = $1', [spec]);
                if (specResult.rows.length > 0) {
                    await client.query(
                        'INSERT INTO therapist_specializations (therapist_id, specialization_id) VALUES ($1, $2)',
                        [id, specResult.rows[0].id]
                    );
                }
            }
        }

        // Actualizar idiomas si se proporcionan
        if (updates.languages) {
            await client.query('DELETE FROM therapist_languages WHERE therapist_id = $1', [id]);

            for (const lang of updates.languages) {
                const langResult = await client.query('SELECT id FROM languages WHERE name = $1', [lang]);
                if (langResult.rows.length > 0) {
                    await client.query(
                        'INSERT INTO therapist_languages (therapist_id, language_id) VALUES ($1, $2)',
                        [id, langResult.rows[0].id]
                    );
                }
            }
        }

        // Actualizar tipos de sesión si se proporcionan
        if (updates.session_types) {
            await client.query('DELETE FROM therapist_session_types WHERE therapist_id = $1', [id]);

            for (const sessionType of updates.session_types) {
                const stResult = await client.query('SELECT id FROM session_types WHERE display_name = $1', [sessionType]);
                if (stResult.rows.length > 0) {
                    await client.query(
                        'INSERT INTO therapist_session_types (therapist_id, session_type_id) VALUES ($1, $2)',
                        [id, stResult.rows[0].id]
                    );
                }
            }
        }

        // Actualizar educación si se proporciona
        if (updates.education) {
            await client.query('DELETE FROM education WHERE therapist_id = $1', [id]);

            for (const edu of updates.education) {
                await client.query(
                    'INSERT INTO education (therapist_id, degree, university, year) VALUES ($1, $2, $3, $4)',
                    [id, edu.degree, edu.university, edu.year]
                );
            }
        }

        await client.query('COMMIT');
        return await getTherapistById(id);

    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
};

// Eliminar terapeuta (soft delete)
const deleteTherapist = async (id) => {
    const result = await query(
        'UPDATE therapists SET is_active = false WHERE id = $1 RETURNING *',
        [id]
    );
    return result.rows[0];
};

// Obtener todas las especialidades disponibles
const getAllSpecializations = async () => {
    const result = await query('SELECT * FROM specializations ORDER BY name');
    return result.rows;
};

// Obtener todos los idiomas disponibles
const getAllLanguages = async () => {
    const result = await query('SELECT * FROM languages ORDER BY name');
    return result.rows;
};

// Obtener IDs de colores de calendario ya en uso por terapeutas (activos e inactivos para billing)
const getUsedCalendarColors = async () => {
    const result = await query(`
        SELECT DISTINCT calendar_color_id 
        FROM therapists 
        WHERE calendar_color_id IS NOT NULL
            `);
    return result.rows.map(row => row.calendar_color_id);
};

// Obtener terapeutas que NO tienen cuenta de usuario (para el modal de billing)
const getTherapistsWithoutAccount = async () => {
    const result = await query(`
        SELECT t.id, t.full_name, t.is_active
        FROM therapists t
        LEFT JOIN users u ON u.therapist_id = t.id
        WHERE u.id IS NULL
        ORDER BY t.full_name
            `);
    return result.rows;
};

// Crear cuenta de usuario para terapeuta existente
const createAccountForExistingTherapist = async (therapistId, userData) => {
    const client = await getClient();

    try {
        await client.query('BEGIN');

        // Verificar que el terapeuta existe
        const therapistCheck = await client.query('SELECT id, full_name FROM therapists WHERE id = $1', [therapistId]);
        if (therapistCheck.rows.length === 0) {
            throw new Error('Terapeuta no encontrado');
        }

        // Verificar que no tiene ya un usuario
        const userCheck = await client.query('SELECT id FROM users WHERE therapist_id = $1', [therapistId]);
        if (userCheck.rows.length > 0) {
            throw new Error('Este terapeuta ya tiene una cuenta de usuario');
        }

        // Verificar que el email no esté en uso
        const emailCheck = await client.query('SELECT id FROM users WHERE email = $1', [userData.email]);
        if (emailCheck.rows.length > 0) {
            throw new Error('El email ya está registrado');
        }

        const hashedPassword = await bcrypt.hash(userData.password, 10);
        const therapist = therapistCheck.rows[0];

        await client.query(`
            INSERT INTO users(username, email, password, role, is_active, therapist_id)
        VALUES($1, $2, $3, $4, true, $5)
            `, [
            userData.username || generateSlug(therapist.full_name).replace(/-/g, ''),
            userData.email,
            hashedPassword,
            'therapist',
            therapistId
        ]);

        // Crear entrada en billing_data si no existe
        await client.query(`
            INSERT INTO therapist_billing_data(therapist_id, full_name)
        VALUES($1, $2)
            ON CONFLICT(therapist_id) DO NOTHING
            `, [therapistId, therapist.full_name]);

        await client.query('COMMIT');
        return await getTherapistById(therapistId);

    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
};

// Obtener terapeutas OCULTOS (is_active=false) para poder activarlos en la parte pública
const getHiddenTherapists = async () => {
    const result = await query(`
        SELECT t.id, t.full_name, t.photo, t.bio
        FROM therapists t
        WHERE t.is_active = false
        ORDER BY t.full_name
            `);
    return result.rows;
};

// Activar terapeuta (hacerlo visible en la parte pública)
const activateTherapist = async (therapistId, updateData) => {
    const client = await getClient();

    try {
        await client.query('BEGIN');

        // Update therapist data and set is_active = true
        const result = await client.query(`
            UPDATE therapists
        SET
        is_active = true,
            bio = COALESCE($2, bio),
            experience = COALESCE($3, experience),
            methodology = COALESCE($4, methodology),
            license_number = COALESCE($5, license_number),
            label = COALESCE($6, label),
            photo = COALESCE($7, photo),
            updated_at = NOW()
            WHERE id = $1
        RETURNING *
            `, [
            therapistId,
            updateData.bio || null,
            updateData.experience || null,
            updateData.methodology || null,
            updateData.license_number || null,
            updateData.label || null,
            updateData.photo || null
        ]);

        if (result.rows.length === 0) {
            throw new Error('Terapeuta no encontrado');
        }

        await client.query('COMMIT');
        return await getTherapistById(therapistId);

    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
};

// Check if therapist has a user account
const therapistHasAccount = async (therapistId) => {
    const result = await query('SELECT id FROM users WHERE therapist_id = $1', [therapistId]);
    return result.rows.length > 0;
};

// Hide therapist from public (set is_active=false, keep user account)
const hideTherapist = async (therapistId) => {
    const result = await query(
        'UPDATE therapists SET is_active = false, updated_at = NOW() WHERE id = $1 RETURNING *',
        [therapistId]
    );
    return result.rows[0];
};

// Delete only user account (keep therapist record)
const deleteTherapistAccount = async (therapistId) => {
    const client = await getClient();
    try {
        await client.query('BEGIN');

        // Delete billing data if exists
        await client.query('DELETE FROM therapist_billing_data WHERE therapist_id = $1', [therapistId]);

        // Delete user
        const result = await client.query('DELETE FROM users WHERE therapist_id = $1 RETURNING *', [therapistId]);

        await client.query('COMMIT');
        return result.rows[0];
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
};

// Get therapists that HAVE user accounts (for billing deletion list)
const getTherapistsWithAccount = async () => {
    const result = await query(`
        SELECT t.id, t.full_name, t.is_active, t.photo, u.email
        FROM therapists t
        INNER JOIN users u ON u.therapist_id = t.id
        WHERE u.role = 'therapist'
        ORDER BY t.full_name
            `);
    return result.rows;
};

// Delete therapist completely (therapist + user + all related data)
const deleteTherapistCompletely = async (therapistId) => {
    const client = await getClient();
    try {
        await client.query('BEGIN');

        // Delete all related data
        await client.query('DELETE FROM therapist_billing_data WHERE therapist_id = $1', [therapistId]);
        await client.query('DELETE FROM therapist_specializations WHERE therapist_id = $1', [therapistId]);
        await client.query('DELETE FROM therapist_languages WHERE therapist_id = $1', [therapistId]);
        await client.query('DELETE FROM therapist_session_types WHERE therapist_id = $1', [therapistId]);
        await client.query('DELETE FROM education WHERE therapist_id = $1', [therapistId]);
        await client.query('DELETE FROM users WHERE therapist_id = $1', [therapistId]);

        // Delete therapist
        const result = await client.query('DELETE FROM therapists WHERE id = $1 RETURNING *', [therapistId]);

        await client.query('COMMIT');
        return result.rows[0];
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
};

module.exports = {
    getAllTherapists,
    getTherapistById,
    getTherapistBySlug,
    createTherapist,
    updateTherapist,
    deleteTherapist,
    getAllSpecializations,
    getAllLanguages,
    generateSlug,
    createTherapistWithAccount,
    getUsedCalendarColors,
    getTherapistsWithoutAccount,
    createAccountForExistingTherapist,
    getHiddenTherapists,
    activateTherapist,
    therapistHasAccount,
    hideTherapist,
    deleteTherapistAccount,
    getTherapistsWithAccount,
    deleteTherapistCompletely
};
