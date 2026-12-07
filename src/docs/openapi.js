'use strict';
// OpenAPI 3 description of the API, served at /api/docs (interactive) and
// /api/docs/openapi.json. Keep the ROUTES table in step with src/routes/*.

const bearer = [{ bearerAuth: [] }];
const json = schema => ({ required: true, content: { 'application/json': { schema } } });
const obj = (props, required = []) => ({ type: 'object', properties: props, ...(required.length ? { required } : {}) });
const str = { type: 'string' };
const upload = field => ({ required: true, content: { 'multipart/form-data': { schema: obj({ [field]: { type: 'string', format: 'binary' } }, [field]) } } });

// [method, path, tag, summary, options]
const ROUTES = [
  // Auth
  ['post', '/auth/login', 'Auth', 'Sign in. Returns { token, user }, or { mfaRequired, mfaToken } when two-step sign-in is on.', { auth: false, body: json(obj({ email: str, password: str }, ['email', 'password'])) }],
  ['post', '/auth/mfa/verify', 'Auth', 'Second step: authenticator code (or a recovery code) → { token, user }.', { auth: false, body: json(obj({ mfaToken: str, code: str }, ['mfaToken', 'code'])) }],
  ['post', '/auth/mfa/setup', 'Auth', 'Start two-step setup: returns a secret and otpauth:// URL for the authenticator app.'],
  ['post', '/auth/mfa/enable', 'Auth', 'Confirm setup with a code; returns 8 one-time recovery codes.', { body: json(obj({ code: str }, ['code'])) }],
  ['post', '/auth/mfa/disable', 'Auth', 'Turn two-step sign-in off (requires password).', { body: json(obj({ password: str }, ['password'])) }],
  ['post', '/auth/logout', 'Auth', 'Record a sign-out.'],
  ['post', '/auth/logout-all', 'Auth', 'Sign out on every device (revokes all tokens).'],
  ['get', '/auth/me', 'Auth', 'The signed-in user.'],
  ['post', '/auth/forgot-password', 'Auth', 'Email a one-hour reset link (always answers the same way).', { auth: false, body: json(obj({ email: str })) }],
  ['post', '/auth/reset-password', 'Auth', 'Set a new password with the emailed token; signs out every session.', { auth: false, body: json(obj({ token: str, password: str }, ['token', 'password'])) }],
  ['post', '/auth/change-password', 'Auth', 'Change own password; other sessions end, returns a fresh token.', { body: json(obj({ currentPassword: str, newPassword: str }, ['currentPassword', 'newPassword'])) }],
  // Users
  ['get', '/users', 'Users', 'List users (System Admin).'],
  ['post', '/users', 'Users', 'Create a user; sendCredentials emails the login details.'],
  ['get', '/users/{id}', 'Users', 'One user.'],
  ['put', '/users/{id}', 'Users', 'Update a user (role, division, MDA, phone, active…).'],
  ['put', '/users/{id}/permissions', 'Users', 'Per-user permission overrides.'],
  ['delete', '/users/{id}', 'Users', 'Deactivate a user (ends their sessions).'],
  ['post', '/users/{id}/reset-password', 'Users', 'Admin password reset: { password?, sendEmail? }.'],
  ['post', '/users/{id}/reset-mfa', 'Users', 'Turn off a user\'s two-step sign-in (lost phone).'],
  ['get', '/users/role-config', 'Users', 'Role default permissions.'],
  ['put', '/users/role-config/{role}', 'Users', 'Change a role\'s defaults.'],
  ['post', '/users/role-config/reset', 'Users', 'Restore built-in role defaults.'],
  // Assets
  ['get', '/assets', 'Assets', 'List / filter / page the registry.'],
  ['get', '/assets/search', 'Assets', 'Quick search by name/ID.'],
  ['post', '/assets', 'Assets', 'Capture an asset (state must be a recognised state).'],
  ['get', '/assets/{id}', 'Assets', 'One asset (assetId, assetCode or _id).'],
  ['put', '/assets/{id}', 'Assets', 'Partial update.'],
  ['delete', '/assets/{id}', 'Assets', 'Delete an asset.'],
  ['get', '/assets/approvals', 'Approvals', 'Captures by approval status.'],
  ['get', '/assets/approvals/summary', 'Approvals', 'Pending / approved / rejected counts.'],
  ['post', '/assets/{id}/approve', 'Approvals', 'Approve a capture.'],
  ['post', '/assets/{id}/reject', 'Approvals', 'Reject a capture with a reason.'],
  ['get', '/assets/files', 'Files', 'Every photo/document/spreadsheet across assets.'],
  ['post', '/assets/{id}/photos', 'Files', 'Upload a photo (content-checked; virus-scanned when ClamAV is configured).', { body: upload('photo') }],
  ['get', '/assets/{id}/photos/{fileId}', 'Files', 'Download a photo.'],
  ['delete', '/assets/{id}/photos/{fileId}', 'Files', 'Delete a photo.'],
  ['post', '/assets/{id}/documents', 'Files', 'Upload a document.', { body: upload('file') }],
  ['get', '/assets/{id}/documents/{fileId}', 'Files', 'Download a document.'],
  ['delete', '/assets/{id}/documents/{fileId}', 'Files', 'Delete a document.'],
  ['post', '/assets/{id}/excel', 'Files', 'Attach a spreadsheet.', { body: upload('file') }],
  ['post', '/assets/{id}/maintenance', 'Assets', 'Log maintenance.'],
  ['delete', '/assets/{id}/maintenance/{logId}', 'Assets', 'Delete a maintenance entry.'],
  ['put', '/assets/{id}/valuation', 'Assets', 'Update valuation.'],
  ['get', '/assets/{id}/relationships', 'Assets', 'Parent / component links.'],
  ['post', '/assets/{id}/relationships/link', 'Assets', 'Link a component.'],
  ['get', '/assets/{id}/lifecycle', 'Assets', 'Lifecycle stage and history.'],
  ['post', '/assets/{id}/lifecycle/transition', 'Assets', 'Move to another lifecycle stage.'],
  ['post', '/assets/bulk-update', 'Assets', 'Bulk field update.'],
  ['get', '/assets/completeness', 'Assets', 'Completeness report.'],
  ['get', '/assets/export', 'Assets', 'Export (CSV/XLSX/GeoJSON/PDF).'],
  ['get', '/assets/{assetId}/inventory', 'Inventory', 'Inventory items.'],
  ['post', '/assets/{assetId}/inventory', 'Inventory', 'Add an item.'],
  ['get', '/assets/{id}/me-reports', 'M&E', 'M&E reports for an asset.'],
  ['post', '/assets/{id}/me-reports', 'M&E', 'File an M&E report.'],
  ['get', '/assets/me-reports/all', 'M&E', 'All M&E reports.'],
  // Inspections
  ['get', '/inspections', 'Inspections', 'List inspections.'],
  ['get', '/inspections/summary', 'Inspections', 'Overdue / pending / upcoming counts.'],
  ['post', '/inspections', 'Inspections', 'Schedule an inspection.'],
  ['post', '/inspections/{id}/submit', 'Inspections', 'Submit the report.'],
  ['post', '/inspections/{id}/approve', 'Inspections', 'Approve the report (updates the asset).'],
  ['post', '/inspections/{id}/reject', 'Inspections', 'Reject the report.'],
  // Form requests
  ['get', '/form-requests', 'Form requests', 'List (MDA Agents see their own MDA only).'],
  ['post', '/form-requests', 'Form requests', 'Create / submit a compliance form.'],
  ['patch', '/form-requests/{id}', 'Form requests', 'Edit a draft, or review (reviewers).'],
  ['post', '/form-requests/{id}/attachments', 'Form requests', 'Upload a supporting document.', { body: upload('file') }],
  ['post', '/form-requests/{id}/issue-certificate', 'Form requests', 'Issue the certificate.'],
  ['get', '/form-requests/{id}/certificate', 'Form requests', 'Download the certificate.'],
  // Notifications
  ['get', '/notifications', 'Notifications', 'Latest 50 in-app notifications + unread count. Also pushed live over socket.io ("notification" event).'],
  ['post', '/notifications/{id}/read', 'Notifications', 'Mark one read.'],
  ['post', '/notifications/read-all', 'Notifications', 'Mark all read.'],
  ['delete', '/notifications', 'Notifications', 'Clear all.'],
  // Data quality
  ['get', '/data-quality/summary', 'Data quality', 'Counts per issue type and the bad state / MDA spellings.'],
  ['get', '/data-quality/issues', 'Data quality', 'Assets with an issue (?type=, ?value=, ?mine=1, ?page=).'],
  ['post', '/data-quality/fix-state', 'Data quality', 'Rename a state spelling everywhere: { from, to }.'],
  ['post', '/data-quality/fix-mda', 'Data quality', 'Rename an MDA spelling everywhere: { from, to }.'],
  ['post', '/data-quality/assign', 'Data quality', 'Assign assets to someone to fix: { assetIds, userId, note }.'],
  ['post', '/data-quality/verify', 'Data quality', 'Mark fixes verified: { assetIds }.'],
  ['get', '/data-quality/assignees', 'Data quality', 'Staff who can be assigned fixes.'],
  // System
  ['get', '/system/ping', 'System', 'Public liveness + database check (for uptime monitors).', { auth: false }],
  ['get', '/system/health', 'System', 'Detailed health (System Admin).'],
  ['post', '/system/client-errors', 'System', 'Report a browser error.', { auth: false }],
  ['get', '/system/errors', 'System', 'Recent server and browser errors (System Admin).'],
  ['get', '/system/backup', 'System', 'Download a full database backup as Extended JSON (System Admin).'],
  ['get', '/system/enums', 'System', 'Allowed values: states, asset types, conditions…'],
  // Public reports (QR label scans)
  ['get', '/public/assets/{id}', 'Public reports', 'Public details of a scanned asset (name, type, MDA, location). Rate-limited.', { auth: false }],
  ['post', '/public/assets/{id}/reports', 'Public reports', 'Report a problem: { category, severity, description, name?, phone?, email?, lat?, lng? }. 5 per hour per IP.', { auth: false }],
  ['get', '/reports', 'Public reports', 'Report queue (?status=, ?assetId=). MDA Agents see only their MDA.'],
  ['patch', '/reports/{id}', 'Public reports', 'Change status: { status, note } (note required to resolve or dismiss).'],
  ['get', '/public/gallery', 'Public site', 'Assets shown in the website gallery: name, type, state/LGA, caption, photo URLs.', { auth: false }],
  ['get', '/public/photos/{fileId}', 'Public site', 'A gallery photo or published news cover (404 for anything not published).', { auth: false }],
  ['get', '/gallery/assets', 'Public site', 'Assets currently in the public gallery.'],
  ['patch', '/gallery/assets/{id}', 'Public site', 'Show or hide an asset in the gallery: { enabled, caption }. Security facilities are refused.'],
  ['get', '/news', 'News', 'Published articles (?limit=, ?page=, ?category=).', { auth: false }],
  ['get', '/news/ticker', 'News', 'Headlines for the Latest News ticker.', { auth: false }],
  ['get', '/news/{slug}', 'News', 'One published article.', { auth: false }],
  ['get', '/news/manage/all', 'News', 'All articles incl. drafts (System Admin, Supervisor).'],
  ['post', '/news', 'News', 'Create: { title, category, summary, body, byline, coverCaption, inTicker, status }.'],
  ['patch', '/news/{id}', 'News', 'Edit; status: published | draft.'],
  ['delete', '/news/{id}', 'News', 'Delete an article.'],
  ['post', '/news/{id}/cover', 'News', 'Upload the cover image.', { body: upload('photo') }],
  ['delete', '/news/{id}/cover', 'News', 'Remove the cover image.'],
  ['post', '/access-requests', 'Access requests', 'Request an account: { name, email, organisation, requestedRole, reason }. Rate-limited.', { auth: false }],
  ['get', '/access-requests', 'Access requests', 'List requests (?status=). System Admin.'],
  ['patch', '/access-requests/{id}', 'Access requests', 'Approve (after creating the account) or decline: { status, note }. System Admin.'],
  // Training & capacity registry (BTM-CDR)
  ['get', '/cdr/summary', 'Training registry', 'Dashboard: schools, programmes, trainers, trainees, zones, alerts.'],
  ['get', '/cdr/schools', 'Training registry', 'Schools (?status=, ?state=, ?trade=, ?q=).'],
  ['post', '/cdr/schools', 'Training registry', 'Register a school (staff).'],
  ['get', '/cdr/schools/{id}', 'Training registry', 'One school.'],
  ['patch', '/cdr/schools/{id}', 'Training registry', 'Edit a school.'],
  ['post', '/cdr/schools/{id}/submit', 'Training registry', 'Submit for verification (assigns SCH-{state}-{year}-{seq}).'],
  ['post', '/cdr/schools/{id}/verify', 'Training registry', 'Verify or reject: { decision, note }. Not by the registrant.'],
  ['post', '/cdr/schools/{id}/suspend', 'Training registry', 'Suspend or reinstate: { note }.'],
  ['post', '/cdr/schools/{id}/documents', 'Training registry', 'Upload a document.', { body: upload('file') }],
  ['get', '/cdr/programmes', 'Training registry', 'Programmes and trades.'],
  ['post', '/cdr/programmes', 'Training registry', 'Add: { tradeCode, name, trade, level, … }. Trade code cannot change later.'],
  ['post', '/cdr/programmes/{id}/curriculum', 'Training registry', 'New curriculum version: { units, competencies, note }.'],
  ['post', '/cdr/programmes/{id}/status', 'Training registry', 'draft | published | retired.'],
  ['post', '/cdr/programmes/starters', 'Training registry', 'Add the six starter trades as drafts.'],
  ['get', '/cdr/competencies', 'Training registry', 'Competency catalogue (?tradeCode=).'],
  ['post', '/cdr/competencies', 'Training registry', 'Add: { code, title, criteria, knowledge, tools, hse, assessment }.'],
  ['get', '/cdr/people', 'Training registry', 'Trainers and trainees (?kind=, ?status=, ?schoolId=, ?expiring=1).'],
  ['post', '/cdr/people', 'Training registry', 'Register a trainer or trainee (trainees need consent: true).'],
  ['post', '/cdr/people/{id}/verify', 'Training registry', 'Verify or suspend a trainer.'],
  ['get', '/cdr/people/{id}/progress', 'Training registry', 'Cohorts, attendance and competencies for one person.'],
  ['get', '/cdr/cohorts', 'Training assessment', 'Cohorts (?status=, ?schoolId=, ?personId=) with attendance rates.'],
  ['post', '/cdr/cohorts', 'Training assessment', 'Create: { name, programmeId, schoolId, startDate, endDate } (assigns COH-{state}-{year}-{seq}).'],
  ['get', '/cdr/cohorts/{id}', 'Training assessment', 'Cohort with trainers, trainees (attendance, competencies) and sessions.'],
  ['patch', '/cdr/cohorts/{id}', 'Training assessment', 'Edit, assign trainers (verified only) or enrol trainees (active only).'],
  ['post', '/cdr/cohorts/{id}/status', 'Training assessment', 'published (checks set-up, fixes the curriculum) | completed | cancelled (needs note).'],
  ['post', '/cdr/cohorts/{id}/sessions', 'Training assessment', 'Schedule: { date, start, end, topic, lateAfter, weeks } (times WAT).'],
  ['get', '/cdr/cohorts/{id}/assessment', 'Training assessment', 'Competencies, candidates and results for scoring.'],
  ['get', '/cdr/sessions/{id}', 'Training assessment', 'Session with roster and attendance.'],
  ['post', '/cdr/sessions/{id}/start', 'Training assessment', 'Open the session for attendance (not more than a day early).'],
  ['post', '/cdr/sessions/{id}/marks', 'Training assessment', 'Attendance marks: { marks: [{ clientId, code | personId, method, status?, at, note? }] }. Re-sending the same clientId is ignored.'],
  ['post', '/cdr/sessions/{id}/close', 'Training assessment', 'Close; unmarked trainees are recorded absent.'],
  ['post', '/cdr/results', 'Training assessment', 'Open (or return) a draft result: { cohortId, personId, competencyCode }.'],
  ['patch', '/cdr/results/{id}', 'Training assessment', 'Draft scores (0–4 per criterion), outcome, notes. 423 once signed.'],
  ['post', '/cdr/results/{id}/sign', 'Training assessment', 'Assessor sign-off; the result is then locked.'],
  ['post', '/cdr/results/{id}/evidence', 'Training assessment', 'Upload evidence to a draft result.', { body: upload('file') }],
  ['post', '/cdr/results/{id}/amendments', 'Training assessment', 'Ask to change a signed result: { reason, scores, outcome, notes }.'],
  ['post', '/cdr/results/{id}/amendments/{aid}/decide', 'Training assessment', 'Supervisor decision: { decision: approved | rejected, note }. Not by the requester.'],
  ['get', '/cdr/amendments', 'Training assessment', 'Amendments (?status=pending|approved|rejected).'],
  ['get', '/public/schools/meta', 'School portal', 'States and published trades.', { auth: false }],
  ['post', '/public/schools/applications', 'School portal', 'Start an application → { token }.', { auth: false }],
  ['get', '/public/schools/applications/{token}', 'School portal', 'Application and status.', { auth: false }],
  ['put', '/public/schools/applications/{token}', 'School portal', 'Save draft.', { auth: false }],
  ['post', '/public/schools/applications/{token}/documents', 'School portal', 'Upload a document.', { auth: false, body: upload('file') }],
  ['post', '/public/schools/applications/{token}/submit', 'School portal', 'Submit: { declarationName }.', { auth: false }],
  // Building Training & Maintenance
  ['get', '/btm/summary', 'Building Training & Maintenance', 'Open/overdue work orders, plans due, training totals.'],
  ['get', '/btm/plans', 'Building Training & Maintenance', 'Planned maintenance tasks (?assetId=, ?all=1 for inactive too).'],
  ['post', '/btm/plans', 'Building Training & Maintenance', 'Add a planned task: { assetId, task, category, frequency, nextDue, assignedTo, notes }.'],
  ['patch', '/btm/plans/{id}', 'Building Training & Maintenance', 'Edit a planned task.'],
  ['delete', '/btm/plans/{id}', 'Building Training & Maintenance', 'Delete a planned task.'],
  ['post', '/btm/plans/{id}/work-order', 'Building Training & Maintenance', 'Raise a work order for a planned task.'],
  ['get', '/btm/work-orders', 'Building Training & Maintenance', 'Work orders (?status=active|Open|…, ?assetId=).'],
  ['post', '/btm/work-orders', 'Building Training & Maintenance', 'Raise a work order: { assetId, title, … } or { reportId } from a public report.'],
  ['patch', '/btm/work-orders/{id}', 'Building Training & Maintenance', 'Edit or change status. Completed needs completionNote; writes the asset maintenance log.'],
  ['get', '/btm/training', 'Building Training & Maintenance', 'Training sessions.'],
  ['post', '/btm/training', 'Building Training & Maintenance', 'Record a session: { title, topic, date, venue, assetId, facilitator, attendees: [{ name, organisation }] }.'],
  ['patch', '/btm/training/{id}', 'Building Training & Maintenance', 'Edit a session.'],
  ['delete', '/btm/training/{id}', 'Building Training & Maintenance', 'Delete a session.'],
  // Other
  ['get', '/analytics/dashboard', 'Analytics', 'Dashboard KPIs.'],
  ['get', '/audit', 'Audit', 'Audit log (paged, filterable).'],
  ['get', '/settings', 'Settings', 'Platform settings.'],
  ['put', '/settings', 'Settings', 'Update settings.'],
  ['get', '/mdas', 'MDAs', 'MDA list.'],
  ['post', '/mdas', 'MDAs', 'Add an MDA.'],
  ['post', '/ocr/scan', 'OCR', 'Scan a document image.', { body: upload('file') }],
  ['get', '/assets/spatial/near', 'Spatial', 'Assets near a point.'],
];

function buildSpec(serverUrl = '/api') {
  const paths = {};
  for (const [method, path, tag, summary, opts = {}] of ROUTES) {
    const params = [...path.matchAll(/\{(\w+)\}/g)].map(m => ({ name: m[1], in: 'path', required: true, schema: str }));
    (paths[path] ||= {})[method] = {
      tags: [tag], summary,
      ...(params.length ? { parameters: params } : {}),
      ...(opts.body ? { requestBody: opts.body } : {}),
      ...(opts.auth === false ? { security: [] } : {}),
      responses: { 200: { description: 'OK' }, 401: { description: 'Not signed in / session ended' }, 403: { description: 'Not allowed' } },
    };
  }
  return {
    openapi: '3.0.3',
    info: {
      title: 'FPAMAS API',
      version: '1.0',
      description: 'Federal Public Asset Management API. Send `Authorization: Bearer <token>` from /auth/login. Money values are naira unless noted; dates are ISO 8601.',
    },
    servers: [{ url: serverUrl }],
    components: { securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } } },
    security: bearer,
    paths,
  };
}

const DOCS_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>FPAMAS API</title>
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/swagger-ui/5.17.14/swagger-ui.min.css"></head>
<body><div id="ui"></div><script src="https://cdnjs.cloudflare.com/ajax/libs/swagger-ui/5.17.14/swagger-ui-bundle.min.js"></script>
<script>SwaggerUIBundle({ url: 'openapi.json', dom_id: '#ui', persistAuthorization: true });</script></body></html>`;

// Swagger UI loads from cdnjs, so this page gets its own CSP (helmet's default blocks it).
const DOCS_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com; img-src 'self' data: https:; connect-src 'self'";

module.exports = { buildSpec, DOCS_HTML, DOCS_CSP, ROUTES };
