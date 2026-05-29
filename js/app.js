/**
 * app.js — Main application controller
 */

// ── Globals ───────────────────────────────────────────────────────────────────
let processor    = null;
let workspace    = null;
let projects     = [];
let activeId     = null;
let autosaveT    = null;
let showOriginal = false;
let spaceHeld    = false;
let dbReady      = false;
let reprocessTimer = null;

// ── Bootstrap ──────────────────────────────────────────────────────────────────
window.addEventListener('DOMContentLoaded', async () => {
  try {
    await DB.init();
    dbReady = true;
  } catch (err) {
    console.warn('IndexedDB unavailable — running without persistence:', err);
  }

  processor = new ImageProcessor();
  workspace = new Workspace(document.getElementById('workspace-canvas'));

  setupUI();
  setupKeyboard();
  setupDragDrop();

  if (dbReady) {
    await loadProjectList();
    await restoreLastSession();
  } else {
    activeId = 'mem-' + Date.now();
    projects = [{ id: activeId, name: 'My Trace', hasImage: false,
                  filterSettings: { ...ImageProcessor.PRESETS.balanced } }];
    rebuildProjectSelect();
  }

  setStatus('Ready — drop an image or click Upload');
});

// ── UI wiring ──────────────────────────────────────────────────────────────────
function setupUI() {

  // Upload
  const fileInput   = document.getElementById('file-input');
  const uploadLabel = document.getElementById('upload-label');
  const btnReupload = document.getElementById('btn-reupload');

  // label has NO for="file-input" so only this JS handler opens the dialog
  uploadLabel.addEventListener('click', () => fileInput.click());
  btnReupload.addEventListener('click', () => fileInput.click());

  fileInput.addEventListener('change', () => {
    if (fileInput.files[0]) {
      handleFileUpload(fileInput.files[0]);
      // Reset so same file can be re-selected
      fileInput.value = '';
    }
  });

  // Presets
  document.querySelectorAll('.preset-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.preset-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      processor.applyPreset(btn.dataset.preset);
      syncSlidersFromSettings();
      reprocess();
    });
  });

  // Sliders
  const sliders = [
    { id: 'sl-black',    key: 'blackStrength',   valId: 'val-black'    },
    { id: 'sl-contrast', key: 'contrast',        valId: 'val-contrast' },
    { id: 'sl-gray',     key: 'grayDetail',      valId: 'val-gray'     },
    { id: 'sl-edge',     key: 'edgeEnhancement', valId: 'val-edge'     },
    { id: 'sl-noise',    key: 'noiseReduction',  valId: 'val-noise'    },
    { id: 'sl-thresh',   key: 'thresholdAssist', valId: 'val-thresh'   },
  ];

  sliders.forEach(({ id, key, valId }) => {
    const el  = document.getElementById(id);
    const val = document.getElementById(valId);
    el.addEventListener('input', () => {
      processor.settings[key] = parseInt(el.value, 10);
      val.textContent = el.value;
      clearActivePreset();
      reprocess();
    });
  });

  // Output
  document.getElementById('btn-toggle-original').addEventListener('click', () => {
    showOriginal = !showOriginal;
    document.getElementById('btn-toggle-original').textContent =
      showOriginal ? '👁 Show Processed' : '👁 Show Original';
    updateWorkspaceSource();
  });

  document.getElementById('btn-send-workspace').addEventListener('click', () => {
    updateWorkspaceSource();
    setStatus('Canvas updated');
  });

  document.getElementById('btn-download').addEventListener('click', downloadProcessed);

  // Crop
  document.getElementById('btn-crop-mode').addEventListener('click', () => {
    workspace.setCropMode(true);
    document.getElementById('btn-crop-mode').style.display  = 'none';
    document.getElementById('btn-crop-apply').style.display = 'block';
    document.getElementById('btn-crop-reset').style.display = 'block';
    setStatus('Crop mode — drag to reposition crop region');
  });

  document.getElementById('btn-crop-apply').addEventListener('click', () => {
    workspace.applyCrop();
    exitCropUI();
    setStatus('Crop applied');
    scheduleAutosave();
  });

  document.getElementById('btn-crop-reset').addEventListener('click', () => {
    workspace.resetCrop();
    exitCropUI();
    setStatus('Crop reset');
    scheduleAutosave();
  });

  // Rotation fine controls
  const rotInput  = document.getElementById('rot-input');
  const rotSlider = document.getElementById('sl-rotation');

  rotInput.addEventListener('change', () => {
    const v = parseFloat(rotInput.value) || 0;
    workspace.setRotation(v);
    rotSlider.value = v;
    updateBottomBar();
    scheduleAutosave();
  });

  rotSlider.addEventListener('input', () => {
    const v = parseFloat(rotSlider.value);
    workspace.setRotation(v);
    rotInput.value = v.toFixed(1);
    updateBottomBar();
  });

  document.getElementById('rot-minus').addEventListener('click', () => {
    const v = (parseFloat(rotInput.value) || 0) - 1;
    workspace.setRotation(v);
    rotInput.value  = v.toFixed(1);
    rotSlider.value = v;
    updateBottomBar();
    scheduleAutosave();
  });

  document.getElementById('rot-plus').addEventListener('click', () => {
    const v = (parseFloat(rotInput.value) || 0) + 1;
    workspace.setRotation(v);
    rotInput.value  = v.toFixed(1);
    rotSlider.value = v;
    updateBottomBar();
    scheduleAutosave();
  });

  // Bottom bar
  document.getElementById('btn-fit').addEventListener('click',    () => { workspace.fitToSheet();     updateBottomBar(); scheduleAutosave(); });
  document.getElementById('btn-fill').addEventListener('click',   () => { workspace.fillSheet();      updateBottomBar(); scheduleAutosave(); });
  document.getElementById('btn-center').addEventListener('click', () => { workspace.centerImage();    updateBottomBar(); scheduleAutosave(); });
  document.getElementById('btn-reset').addEventListener('click',  () => { workspace.resetTransform(); updateBottomBar(); syncRotation(0);    scheduleAutosave(); });
  document.getElementById('btn-flip').addEventListener('click',   () => { workspace.flipH();          updateBottomBar(); scheduleAutosave(); });
  document.getElementById('btn-zoom-in').addEventListener('click', () => { workspace.zoomView(0.2);  updateBottomBar(); });
  document.getElementById('btn-zoom-out').addEventListener('click',() => { workspace.zoomView(-0.2); updateBottomBar(); });

  // Typeable zoom — commit on Enter/blur, accept 10–800%
  const zoomInput = document.getElementById('bb-zoom-input');
  const commitZoom = () => {
    let pct = parseFloat(zoomInput.value);
    if (!isFinite(pct)) pct = 100;
    pct = Math.max(10, Math.min(800, pct));
    workspace.viewZoom = pct / 100;
    workspace._dirty   = true;
    zoomInput.value    = Math.round(pct);
    updateBottomBar();
  };
  zoomInput.addEventListener('change', commitZoom);
  zoomInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); commitZoom(); zoomInput.blur(); }
  });

  // Project controls
  document.getElementById('btn-new-project').addEventListener('click', () => createNewProject(false));
  document.getElementById('btn-rename-project').addEventListener('click', renameCurrentProject);
  document.getElementById('btn-save-project').addEventListener('click', saveCurrentProject);
  document.getElementById('btn-delete-project').addEventListener('click', deleteCurrentProject);
  document.getElementById('project-select').addEventListener('change', (e) => switchProject(e.target.value));

  // Fullscreen
  document.getElementById('btn-fullscreen').addEventListener('click', enterFullscreen);
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement) document.body.classList.remove('fs-mode');
  });

  // workspace.onChange — single registration handles bottom bar, rotation sync, and autosave
  workspace.onChange((t) => {
    updateBottomBar();
    syncRotation(t.rotation || 0);
    if (dbReady) scheduleAutosave();
  });
}

// ── Keyboard shortcuts ─────────────────────────────────────────────────────────
function setupKeyboard() {
  const isTyping = (e) => {
    const t = e.target;
    return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
  };
  document.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && !isTyping(e)) { spaceHeld = true; e.preventDefault(); return; }
    if (e.key  === 'Escape' && document.fullscreenElement) { document.exitFullscreen(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); saveCurrentProject(); return; }
    if (e.key === 'F11') { e.preventDefault(); enterFullscreen(); return; }
  });
  document.addEventListener('keyup', (e) => {
    if (e.code === 'Space') spaceHeld = false;
  });
}

// ── Drag-and-drop ──────────────────────────────────────────────────────────────
function setupDragDrop() {
  const onDrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    document.getElementById('upload-label').classList.remove('dragover');
    if (!e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files[0]) return;
    const file = e.dataTransfer.files[0];
    if (file && /image\/(png|jpe?g|webp)/.test(file.type)) handleFileUpload(file);
  };

  document.getElementById('workspace-section').addEventListener('dragover', (e) => {
    e.preventDefault();
    document.getElementById('upload-label').classList.add('dragover');
  });
  document.getElementById('workspace-section').addEventListener('dragleave', () => {
    document.getElementById('upload-label').classList.remove('dragover');
  });
  document.getElementById('workspace-section').addEventListener('drop', onDrop);
  // Body listeners prevent the browser from navigating away when an image
  // is dropped *outside* the workspace; they must not re-trigger upload.
  document.body.addEventListener('dragover', (e) => e.preventDefault());
  document.body.addEventListener('drop', (e) => e.preventDefault());
}

// ── File upload ────────────────────────────────────────────────────────────────
async function handleFileUpload(file) {
  if (!activeId) await createNewProject(true);
  setStatus('Loading image…');

  const url = URL.createObjectURL(file);
  const img = new Image();

  img.onload = () => {
    if (!processor.loadImage(img)) {
      setStatus('Could not read image pixels');
      URL.revokeObjectURL(url);
      return;
    }

    // Show original immediately — user sees something right away
    workspace.setSource(processor._srcCanvas);
    workspace.fitToSheet();

    // Update sidebar
    document.getElementById('upload-hint').innerHTML =
      '<strong>' + file.name + '</strong><br><span class="upload-sub">Click to replace</span>';
    document.getElementById('btn-reupload').style.display = 'block';

    // Apply saved or default preset
    const preset = (getCurrentProject()?.filterSettings?.preset) || 'balanced';
    processor.applyPreset(preset);
    syncSlidersFromSettings();

    URL.revokeObjectURL(url);

    // Process in background after a short yield so canvas renders first
    setStatus('Processing manga style…');
    setTimeout(() => {
      try {
        processor.process();
      } catch (e) {
        console.error('Processing error:', e);
        setStatus('Processing error — see console');
        return;
      }
      updateWorkspaceSource();
      setStatus('Ready');

      if (dbReady) {
        processor.getOrigBlob()
          .then(blob => DB.saveImageBlob(activeId, 'orig', blob))
          .catch(console.warn);
      }
      updateProjectMeta({ hasImage: true, imgName: file.name });
      scheduleAutosave();
    }, 30);
  };

  img.onerror = () => setStatus('Failed to load — is it a valid PNG/JPG/WEBP?');
  img.src = url;
}

// ── Processing ─────────────────────────────────────────────────────────────────
function reprocess() {
  if (!processor.hasImage) return;
  clearTimeout(reprocessTimer);
  reprocessTimer = setTimeout(() => {
    setStatus('Processing…');
    setTimeout(() => {
      try {
        processor.process();
      } catch (e) {
        console.error('Processing error:', e);
        setStatus('Processing error');
        return;
      }
      updateWorkspaceSource();
      setStatus('Ready');
      scheduleAutosave();
    }, 0);
  }, 80);
}

function updateWorkspaceSource() {
  if (!processor.hasImage) return;
  const src = showOriginal ? processor._srcCanvas : processor.outputCanvas;
  workspace.setSource(src);
}

// ── Download ───────────────────────────────────────────────────────────────────
async function downloadProcessed() {
  if (!processor.hasImage) { setStatus('No image to download'); return; }
  const url = processor.getDataURL();
  const a   = document.createElement('a');
  a.href    = url;
  a.download = ((getCurrentProject()?.name) || 'trace') + '_manga.png';
  a.click();
  setStatus('Downloaded');
}

// ── Project management ─────────────────────────────────────────────────────────
function genId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function getCurrentProject() {
  return projects.find(p => p.id === activeId) || null;
}

async function createNewProject(silent) {
  const defaultName = 'Project ' + (projects.length + 1);
  const name = silent
    ? defaultName
    : (prompt('Project name:', defaultName) || defaultName);

  const project = {
    id:             genId(),
    name,
    created:        Date.now(),
    updated:        Date.now(),
    hasImage:       false,
    imgName:        '',
    filterSettings: { ...processor.settings },
    transform:      {},
  };

  projects.push(project);
  if (dbReady) await DB.put('projects', project).catch(console.warn);
  activeId = project.id;

  // Reset workspace
  processor.hasImage = false;
  workspace.source   = null;
  workspace.resetTransform();
  workspace._dirty   = true;

  document.getElementById('upload-hint').innerHTML =
    'Drop image here<br><span class="upload-sub">PNG · JPG · WEBP</span>';
  document.getElementById('btn-reupload').style.display = 'none';

  rebuildProjectSelect();
  if (dbReady) DB.setState('lastProjectId', activeId).catch(console.warn);
  setStatus('Project "' + name + '" created');
  return project;
}

async function saveCurrentProject() {
  if (!activeId) await createNewProject(true);
  const project = getCurrentProject();
  if (!project) return;

  project.updated        = Date.now();
  project.filterSettings = { ...processor.settings };
  project.transform      = workspace.getTransform();

  if (dbReady) {
    try {
      await DB.put('projects', project);
      await DB.setState('lastProjectId', activeId);
      if (processor.hasImage) {
        const blob = await processor.getBlob();
        await DB.saveImageBlob(activeId, 'proc', blob);
      }
      setStatus('Saved ✓');
    } catch (e) {
      console.warn('Save failed:', e);
      setStatus('Save failed — check console');
    }
  } else {
    setStatus('Saved (memory only — no persistence)');
  }
}

async function renameCurrentProject() {
  const project = getCurrentProject();
  if (!project) { setStatus('No project to rename'); return; }
  const newName = prompt('Rename project:', project.name);
  if (newName === null) return;            // cancelled
  const trimmed = newName.trim();
  if (!trimmed || trimmed === project.name) return;
  project.name    = trimmed;
  project.updated = Date.now();
  rebuildProjectSelect();
  if (dbReady) {
    try { await DB.put('projects', project); }
    catch (e) { console.warn('Rename save failed:', e); }
  }
  setStatus('Renamed to "' + trimmed + '"');
}

async function deleteCurrentProject() {
  if (!activeId) return;
  const project = getCurrentProject();
  if (!project) return;
  if (!confirm('Delete "' + project.name + '"?')) return;

  if (dbReady) {
    await DB.remove('projects', activeId).catch(console.warn);
    await DB.deleteProjectImages(activeId).catch(console.warn);
  }
  projects = projects.filter(p => p.id !== activeId);
  activeId = null;

  if (projects.length > 0) {
    await switchProject(projects[projects.length - 1].id);
  } else {
    await createNewProject(true);
  }
  rebuildProjectSelect();
  setStatus('Project deleted');
}

async function switchProject(id) {
  if (activeId) await saveCurrentProject();

  activeId = id;
  if (dbReady) DB.setState('lastProjectId', id).catch(console.warn);

  const project = getCurrentProject();
  if (!project) return;

  if (project.filterSettings) {
    processor.settings = { ...project.filterSettings };
    syncSlidersFromSettings();
  }

  if (project.transform && Object.keys(project.transform).length) {
    workspace.setTransform(project.transform);
    syncRotation(project.transform.rotation || 0);
    updateBottomBar();
  }

  if (project.hasImage && dbReady) {
    setStatus('Loading image…');
    const blob = await DB.loadImageBlob(id, 'orig').catch(() => null);
    if (blob) {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        processor.loadImage(img);
        processor.process();
        updateWorkspaceSource();
        // Restore saved transform (overrides fitToSheet)
        if (project.transform && Object.keys(project.transform).length) {
          workspace.setTransform(project.transform);
        } else {
          workspace.fitToSheet();
        }
        document.getElementById('upload-hint').innerHTML =
          '<strong>' + (project.imgName || 'Image') + '</strong><br><span class="upload-sub">Click to replace</span>';
        document.getElementById('btn-reupload').style.display = 'block';
        setStatus('Project loaded');
        URL.revokeObjectURL(url);
      };
      img.src = url;
    } else {
      setStatus('Image missing — please re-upload');
      document.getElementById('upload-hint').innerHTML =
        '⚠ Image missing<br><span class="upload-sub">Click to re-upload</span>';
    }
  } else {
    processor.hasImage = false;
    workspace.source   = null;
    workspace._dirty   = true;
    document.getElementById('upload-hint').innerHTML =
      'Drop image here<br><span class="upload-sub">PNG · JPG · WEBP</span>';
    document.getElementById('btn-reupload').style.display = 'none';
    setStatus('Project loaded (no image)');
  }

  rebuildProjectSelect();
}

function updateProjectMeta(patch) {
  const project = getCurrentProject();
  if (project) Object.assign(project, patch);
}

// ── Persistence ────────────────────────────────────────────────────────────────
function scheduleAutosave() {
  clearTimeout(autosaveT);
  autosaveT = setTimeout(() => saveCurrentProject(), 1500);
}

async function loadProjectList() {
  projects = (await DB.getAll('projects').catch(() => [])) || [];
}

async function restoreLastSession() {
  const lastId = await DB.getState('lastProjectId').catch(() => null);

  if (projects.length === 0) {
    await createNewProject(true);
    return;
  }

  rebuildProjectSelect();
  const target = (lastId && projects.find(p => p.id === lastId))
    ? lastId
    : projects[projects.length - 1].id;
  await switchProject(target);
}

function rebuildProjectSelect() {
  const sel = document.getElementById('project-select');
  sel.innerHTML = '';
  projects.forEach(p => {
    const opt     = document.createElement('option');
    opt.value     = p.id;
    opt.textContent = p.name;
    if (p.id === activeId) opt.selected = true;
    sel.appendChild(opt);
  });
}

// ── Fullscreen ─────────────────────────────────────────────────────────────────
function enterFullscreen() {
  const el = document.getElementById('workspace-section');
  document.body.classList.add('fs-mode');
  (el.requestFullscreen || el.webkitRequestFullscreen || (() => {})).call(el);
  setTimeout(() => { workspace._dirty = true; }, 200);
}

// ── UI helpers ─────────────────────────────────────────────────────────────────
function syncSlidersFromSettings() {
  const s = processor.settings;
  const map = {
    'sl-black':    ['blackStrength',   'val-black'],
    'sl-contrast': ['contrast',        'val-contrast'],
    'sl-gray':     ['grayDetail',      'val-gray'],
    'sl-edge':     ['edgeEnhancement', 'val-edge'],
    'sl-noise':    ['noiseReduction',  'val-noise'],
    'sl-thresh':   ['thresholdAssist', 'val-thresh'],
  };
  Object.entries(map).forEach(([slId, [key, valId]]) => {
    document.getElementById(slId).value    = s[key];
    document.getElementById(valId).textContent = s[key];
  });
}

function clearActivePreset() {
  document.querySelectorAll('.preset-btn').forEach(b => b.classList.remove('active'));
}

function syncRotation(deg) {
  const d = typeof deg === 'number' ? deg : 0;
  document.getElementById('rot-input').value   = d.toFixed(1);
  document.getElementById('sl-rotation').value = d;
}

function updateBottomBar() {
  const t = workspace.getTransform();
  const zEl = document.getElementById('bb-zoom-input');
  // Don't overwrite while the user is mid-typing
  if (zEl && document.activeElement !== zEl) {
    zEl.value = Math.round(workspace.viewZoom * 100);
  }
  document.getElementById('bb-rotate').textContent = (t.rotation || 0).toFixed(1) + '°';
}

function setStatus(msg) {
  const el = document.getElementById('bb-status');
  if (el) el.textContent = msg;
}

function exitCropUI() {
  workspace.setCropMode(false);
  document.getElementById('btn-crop-mode').style.display  = 'block';
  document.getElementById('btn-crop-apply').style.display = 'none';
  document.getElementById('btn-crop-reset').style.display = 'none';
}

window.addEventListener('beforeunload', () => {
  clearTimeout(autosaveT);
  if (activeId) saveCurrentProject();
});
