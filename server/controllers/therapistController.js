const {
  getAllTherapists,
  getTherapistById,
  getTherapistBySlug,
  createTherapist,
  updateTherapist,
  deleteTherapist,
  getUsedCalendarColors,
  getTherapistsWithoutAccount,
  getHiddenTherapists,
  activateTherapist,
  therapistHasAccount,
  hideTherapist,
  deleteTherapistAccount,
  getTherapistsWithAccount,
  deleteTherapistCompletely
} = require('../models/therapistQueries');

// @desc    Get all therapists
// @route   GET /api/therapists
// @access  Public
exports.getTherapists = async (req, res) => {
  try {
    const therapists = await getAllTherapists();
    res.json(therapists);
  } catch (error) {
    console.error('Get therapists error:', error);
    res.status(500).json({ message: 'Server error' });
  }
};

// @desc    Get single therapist
// @route   GET /api/therapists/:id
// @access  Public
exports.getTherapist = async (req, res) => {
  try {
    const { id } = req.params;

    //  Intentar buscar por ID o por slug
    let therapist;
    if (isNaN(id)) {
      // Si no es un número, buscar por slug
      therapist = await getTherapistBySlug(id);
    } else {
      therapist = await getTherapistById(id);
    }

    if (!therapist || !therapist.is_active) {
      return res.status(404).json({ message: 'Therapist not found' });
    }

    res.json(therapist);
  } catch (error) {
    console.error('Get therapist error:', error);
    res.status(500).json({ message: 'Server error' });
  }
};

// @desc    Create therapist
// @route   POST /api/therapists
// @access  Private/Admin
exports.createTherapist = async (req, res) => {
  try {
    // Normalizar datos entrantes (multipart/form-data puede enviar arrays como strings)
    const therapistData = { ...req.body };

    // Asegurar que los arrays sean arrays
    if (typeof therapistData.specializations === 'string') {
      try {
        therapistData.specializations = JSON.parse(therapistData.specializations);
      } catch {
        therapistData.specializations = therapistData.specializations.split(',').map(s => s.trim());
      }
    }

    if (typeof therapistData.languages === 'string') {
      try {
        therapistData.languages = JSON.parse(therapistData.languages);
      } catch {
        therapistData.languages = therapistData.languages.split(',').map(s => s.trim());
      }
    }

    if (typeof therapistData.session_types === 'string') {
      try {
        therapistData.session_types = JSON.parse(therapistData.session_types);
      } catch {
        therapistData.session_types = therapistData.session_types.split(',').map(s => s.trim());
      }
    }

    if (typeof therapistData.education === 'string') {
      try {
        therapistData.education = JSON.parse(therapistData.education);
      } catch {
        therapistData.education = [];
      }
    }

    // Sanitize calendar_color_id
    if (therapistData.calendar_color_id === '' || therapistData.calendar_color_id === 'null' || !therapistData.calendar_color_id) {
      therapistData.calendar_color_id = null;
    } else {
      therapistData.calendar_color_id = parseInt(therapistData.calendar_color_id, 10);
    }

    // If file was uploaded, use the Cloudinary URL
    if (req.file) {
      therapistData.photo = req.file.path;
    }

    const therapist = await createTherapist(therapistData);
    res.status(201).json(therapist);
  } catch (error) {
    console.error('Create therapist error:', error);
    res.status(400).json({ message: error.message });
  }
};

// @desc    Update therapist photo
// @route   PUT /api/therapists/:id/photo
// @access  Private/Admin
exports.updateTherapistPhoto = async (req, res) => {
  try {
    const { id } = req.params;
    const { photo } = req.body;

    const therapist = await updateTherapist(id, { photo });

    if (!therapist) {
      return res.status(404).json({ message: 'Therapist not found' });
    }

    res.json(therapist);
  } catch (error) {
    console.error('Update therapist photo error:', error);
    res.status(400).json({ message: error.message });
  }
};

// @desc    Update therapist
// @route   PUT /api/therapists/:id
// @access  Private/Admin
exports.updateTherapist = async (req, res) => {
  try {
    const { id } = req.params;
    console.log(`[UPDATE THERAPIST] ID: ${id}`);
    console.log('[UPDATE THERAPIST] File:', req.file);

    const updateData = { ...req.body };

    // Normalizar arrays si vienen como strings
    ['specializations', 'languages', 'session_types'].forEach(field => {
      if (typeof updateData[field] === 'string') {
        try {
          updateData[field] = JSON.parse(updateData[field]);
        } catch {
          updateData[field] = updateData[field].split(',').map(s => s.trim());
        }
      }
    });

    if (typeof updateData.education === 'string') {
      try {
        updateData.education = JSON.parse(updateData.education);
      } catch {
        updateData.education = [];
      }
    }

    // Sanitize calendar_color_id
    if (updateData.calendar_color_id === '' || updateData.calendar_color_id === 'null' || !updateData.calendar_color_id) {
      updateData.calendar_color_id = null;
    } else {
      updateData.calendar_color_id = parseInt(updateData.calendar_color_id, 10);
    }

    // If file was uploaded, use the Cloudinary URL
    if (req.file) {
      updateData.photo = req.file.path;
    }

    const therapist = await updateTherapist(id, updateData);

    if (!therapist) {
      console.log('[UPDATE THERAPIST] Not found');
      return res.status(404).json({ message: 'Therapist not found' });
    }

    res.json(therapist);
  } catch (error) {
    console.error('[UPDATE THERAPIST] Error:', error);
    res.status(500).json({ message: 'Server error: ' + error.message });
  }
};

// @desc    Delete therapist
// @route   DELETE /api/therapists/:id
// @access  Private/Admin
exports.deleteTherapist = async (req, res) => {
  try {
    const { id } = req.params;

    const therapist = await deleteTherapist(id);

    if (!therapist) {
      return res.status(404).json({ message: 'Therapist not found' });
    }

    res.json({ message: 'Therapist removed' });
  } catch (error) {
    console.error('Delete therapist error:', error);
    res.status(500).json({ message: 'Server error' });
  }
};

// @desc    Get calendar colors already in use
// @route   GET /api/therapists/colors/used
// @access  Private/Admin
exports.getUsedColors = async (req, res) => {
  try {
    const usedColors = await getUsedCalendarColors();
    res.json(usedColors);
  } catch (error) {
    console.error('Get used colors error:', error);
    res.status(500).json({ message: 'Server error' });
  }
};

// @desc    Get therapists that don't have a user account yet
// @route   GET /api/therapists/without-account
// @access  Private/Admin
exports.getTherapistsWithoutAccount = async (req, res) => {
  try {
    const therapists = await getTherapistsWithoutAccount();
    res.json(therapists);
  } catch (error) {
    console.error('Get therapists without account error:', error);
    res.status(500).json({ message: 'Server error' });
  }
};

// @desc    Get hidden therapists (is_active=false, billing-only)
// @route   GET /api/therapists/hidden
// @access  Private/Admin
exports.getHiddenTherapists = async (req, res) => {
  try {
    const therapists = await getHiddenTherapists();
    res.json(therapists);
  } catch (error) {
    console.error('Get hidden therapists error:', error);
    res.status(500).json({ message: 'Server error' });
  }
};

// @desc    Activate therapist (make public)
// @route   PUT /api/therapists/:id/activate
// @access  Private/Admin
exports.activateTherapistHandler = async (req, res) => {
  try {
    const { id } = req.params;
    const therapist = await activateTherapist(id, req.body);
    res.json({ message: 'Terapeuta activado correctamente', therapist });
  } catch (error) {
    console.error('Activate therapist error:', error);
    res.status(500).json({ message: 'Error: ' + error.message });
  }
};

// @desc    Check if therapist has account
// @route   GET /api/therapists/:id/has-account
// @access  Private/Admin
exports.checkTherapistHasAccount = async (req, res) => {
  try {
    const { id } = req.params;
    const hasAccount = await therapistHasAccount(id);
    const therapist = await getTherapistById(id);
    res.json({ hasAccount, isActive: therapist?.is_active || false });
  } catch (error) {
    console.error('Check has account error:', error);
    res.status(500).json({ message: 'Server error' });
  }
};

// @desc    Hide therapist from public (keep account)
// @route   PUT /api/therapists/:id/hide
// @access  Private/Admin
exports.hideTherapistHandler = async (req, res) => {
  try {
    const { id } = req.params;
    await hideTherapist(id);
    res.json({ message: 'Terapeuta ocultado de la web pública' });
  } catch (error) {
    console.error('Hide therapist error:', error);
    res.status(500).json({ message: 'Error: ' + error.message });
  }
};

// @desc    Delete only user account (keep therapist)
// @route   DELETE /api/therapists/:id/account
// @access  Private/Admin
exports.deleteTherapistAccountHandler = async (req, res) => {
  try {
    const { id } = req.params;
    await deleteTherapistAccount(id);
    res.json({ message: 'Cuenta de facturación eliminada' });
  } catch (error) {
    console.error('Delete account error:', error);
    res.status(500).json({ message: 'Error: ' + error.message });
  }
};

// @desc    Get therapists with accounts (for billing deletion list)
// @route   GET /api/therapists/with-account
// @access  Private/Admin
exports.getTherapistsWithAccountHandler = async (req, res) => {
  try {
    const therapists = await getTherapistsWithAccount();
    res.json(therapists);
  } catch (error) {
    console.error('Get therapists with account error:', error);
    res.status(500).json({ message: 'Server error' });
  }
};

// @desc    Delete therapist completely (therapist + account)
// @route   DELETE /api/therapists/:id/complete
// @access  Private/Admin
exports.deleteTherapistCompletelyHandler = async (req, res) => {
  try {
    const { id } = req.params;
    await deleteTherapistCompletely(id);
    res.json({ message: 'Terapeuta eliminado completamente' });
  } catch (error) {
    console.error('Delete completely error:', error);
    res.status(500).json({ message: 'Error: ' + error.message });
  }
};
