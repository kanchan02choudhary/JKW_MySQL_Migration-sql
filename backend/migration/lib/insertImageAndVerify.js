const { BLOB_COLUMNS } = require('./transform');
const { compareBlob } = require('./safetyChecks');

async function insertImageAndVerify(pool, productImage, row) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await productImage.insertImage(conn, {
      id: row.id, data: row.data, thumbnailData: row.thumbnail_data, thumbnailContentType: row.thumbnail_content_type,
      sectionData: row.section_data, sectionContentType: row.section_content_type, heroData: row.hero_data, heroContentType: row.hero_content_type,
      contentType: row.content_type, filename: row.filename, legacyExtra: row.legacy_extra ? JSON.parse(row.legacy_extra) : null,
      createdAt: new Date(`${row.created_at.replace(' ', 'T')}Z`), updatedAt: new Date(`${row.updated_at.replace(' ', 'T')}Z`),
    });

    const stored = await productImage.fingerprint(row.id, conn);
    for (const column of BLOB_COLUMNS) {
      const expected = row[column];
      const result = compareBlob(expected, stored ? stored[column] : null);
      if (result.status !== 'match') throw new Error(`Image integrity verification failed for ${column}: ${result.status}`);
    }

    await conn.commit();
  } catch (error) {
    try {
      await conn.rollback();
    } catch (_) {
      throw new Error('Image migration failed and its transaction could not be rolled back');
    }
    throw error;
  } finally {
    conn.release();
  }
}

module.exports = { insertImageAndVerify };
