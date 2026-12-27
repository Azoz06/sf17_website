/**
 * SF17 central catalog: categories, tracks, codes, required files, colleges and shared validation.
 *
 * SINGLE SOURCE OF TRUTH. The browser loads this file, and the backend uses an identical copy
 * (apps-script/Catalog.gs). After editing, copy the whole content to Catalog.gs and redeploy.
 */
var SF17 = (function () {
  'use strict';

  var MAX_FILE_MB = 50;
  var MAX_FILES_PER_FIELD = 20;
  var CHUNK_BYTES = 5 * 1024 * 1024; // must be a multiple of 256 KB (Drive resumable upload)

  // Only university addresses are accepted.
  var EMAIL_DOMAINS = ['ksu.edu.sa', 'student.ksu.edu.sa'];
  // 'all': one registration per person (e-mail or phone) across every category and track.
  // 'track': one registration per person in each track.
  var DUPLICATE_SCOPE = 'all';

  function normalizeEmail(value) { return String(value || '').trim().toLowerCase(); }
  function isUniversityEmail(value) {
    var parts = normalizeEmail(value).split('@');
    // "+" aliases are refused so one mailbox cannot register twice.
    return parts.length === 2 && /^[a-z0-9_%-]+(\.[a-z0-9_%-]+)*$/.test(parts[0]) && parts[0].length <= 64 && EMAIL_DOMAINS.indexOf(parts[1]) >= 0;
  }

  var GENERIC_FILE_NOTES = [
    'يرجى التأكد من حفظ ملف المشاركة باسم المسار فقط.',
    'يجب عدم إضافة اسم المشارك في النموذج المرفق لتجنب استبعاد المشاركة.'
  ];

  var DOCS = ['pdf', 'doc', 'docx'];
  var COVER = ['pdf', 'doc', 'docx', 'png', 'jpg', 'jpeg'];
  var IMAGES = ['png', 'jpg', 'jpeg'];
  var VIDEOS = ['mp4', 'mov', 'm4v', 'avi', 'mkv', 'webm', 'wmv'];

  var MIME = {
    pdf: ['application/pdf'],
    doc: ['application/msword'],
    docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ppt: ['application/vnd.ms-powerpoint'],
    pptx: ['application/vnd.openxmlformats-officedocument.presentationml.presentation'],
    xls: ['application/vnd.ms-excel'],
    xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    csv: ['text/csv', 'application/csv', 'text/plain', 'application/vnd.ms-excel', 'text/comma-separated-values'],
    png: ['image/png'],
    jpg: ['image/jpeg', 'image/pjpeg'],
    jpeg: ['image/jpeg', 'image/pjpeg'],
    mp4: ['video/mp4'],
    mov: ['video/quicktime'],
    m4v: ['video/x-m4v', 'video/mp4'],
    avi: ['video/x-msvideo', 'video/avi', 'video/msvideo', 'video/vnd.avi'],
    mkv: ['video/x-matroska', 'video/matroska'],
    webm: ['video/webm'],
    wmv: ['video/x-ms-wmv', 'video/x-ms-asf']
  };

  function cover(label, errorText) {
    return {
      key: 'cover', title: 'صفحة الغلاف', label: label || 'يرجى رفع صفحة الغلاف', accept: COVER,
      template: { text: 'لتحميل نموذج صفحة الغلاف', link: 'cover' },
      error: errorText || 'يرجى رفع صفحة الغلاف'
    };
  }

  // Each form is an ordered list of items. `type: 'download'` items are links only (no upload).
  var FORMS = {
    research: {
      items: [
        cover(),
        { key: 'research', title: 'ملف البحث', label: 'يرجى رفع ملف المشاركة', accept: DOCS, error: 'يرجى رفع ملف المشاركة',
          notes: ['مراعاة ألا يزيد عدد صفحات البحث عن 20 صفحة.', GENERIC_FILE_NOTES[0], GENERIC_FILE_NOTES[1]] },
        { type: 'download', text: 'لتحميل نموذج التقديم', versions: [
          { label: 'النسخة العربية', link: 'submissionAr' },
          { label: 'النسخة الإنجليزية', link: 'submissionEn' }] },
        { key: 'poster', title: 'الملصق العلمي', label: 'يرجى رفع الملصق العلمي', accept: ['pdf', 'ppt', 'pptx', 'png', 'jpg', 'jpeg'],
          template: { text: 'لتحميل نموذج الملصق العلمي', link: 'poster' }, error: 'يرجى رفع الملصق العلمي' }
      ]
    },
    innovation: {
      items: [
        cover(),
        { key: 'report', title: 'تقرير الابتكار', label: 'يرجى رفع ملف المشاركة', accept: DOCS, error: 'يرجى رفع ملف المشاركة',
          notes: GENERIC_FILE_NOTES, template: { text: 'لتحميل نموذج تقرير الابتكار', link: 'report' } },
        { key: 'presentation', title: 'العرض التقديمي', label: 'يرجى رفع العرض التقديمي للمشاركة', accept: ['ppt', 'pptx', 'pdf'],
          error: 'يرجى رفع العرض التقديمي', notes: GENERIC_FILE_NOTES,
          template: { text: 'لتحميل نموذج العرض التقديمي', link: 'presentation' } }
      ]
    },
    documentary: {
      notes: GENERIC_FILE_NOTES,
      items: [
        cover('يُرجى رفع صفحة غلاف الفيلم الوثائقي'),
        { key: 'work', title: 'ملف المشاركة', label: 'يُرجى رفع ملف المشاركة (الفيلم الوثائقي)', hint: '— 5 دقائق كحد أقصى',
          accept: VIDEOS, error: 'يرجى رفع الفيلم الوثائقي' }
      ]
    },
    speechWriting: {
      items: [
        cover(),
        { key: 'work', title: 'نص الخطبة', label: 'يرجى رفع ملف المشاركة', accept: DOCS, error: 'يرجى رفع ملف المشاركة',
          notes: [
            'الموضوع: أختيار عنوان من الموضوعات المقترحة للملتقى (بشكل فردي وأصيل).',
            'المضمون واللغة: الالتزام بالقيم الإسلامية والأنظمة المرعية، والكتابة بفصحى مبسطة وصحيحة نحويا.',
            'حجم النص: مابين 300 الى 500 كلمة.'] }
      ]
    },
    speechDelivery: {
      items: [
        cover(),
        // Per the V17 specification this field accepts PNG / JPG only. Change `accept` here if that changes.
        { key: 'work', title: 'إلقاء الخطبة', label: 'يرجى رفع ملف المشاركة', hint: '— PNG / JPG فقط', accept: IMAGES,
          error: 'يرجى رفع ملف المشاركة بصيغة PNG أو JPG', notes: GENERIC_FILE_NOTES }
      ]
    },
    story: {
      notes: GENERIC_FILE_NOTES,
      items: [
        cover('يُرجى رفع صفحة غلاف القصة القصيرة'),
        { key: 'work', title: 'ملف المشاركة', label: 'يُرجى رفع ملف المشاركة (القصة القصيرة)', accept: DOCS, error: 'يرجى رفع ملف المشاركة' }
      ]
    },
    art: {
      notes: GENERIC_FILE_NOTES,
      items: [
        cover('يُرجى رفع صفحة غلاف الرسم والتصوير والأعمال اليدوية'),
        { key: 'work', title: 'ملف المشاركة', label: 'يُرجى رفع ملف المشاركة (الرسم والتصوير والأعمال اليدوية)', hint: '— PNG / JPG فقط',
          accept: IMAGES, multiple: true, error: 'يرجى رفع صور بصيغة PNG أو JPG فقط' }
      ]
    }
  };

  /*
   * To complete an unfinished track later: add a form to FORMS, then set `form: 'yourForm'` on the track.
   * To stop accepting registrations for a track or category without removing it: add `closed: true`.
   */
  var CATEGORIES = [
    {
      code: 'A', name: 'محور الأبحاث العلمية',
      description: 'يهدف هذا المحور إلى تنمية المهارات البحثية لدى طلاب وطالبات الجامعة في جميع التخصصات الأكاديمية من خلال إظهار قدراتهم على استعراض نتائج أبحاثهم من خلال الإعداد والعرض والإلقاء والتواصل مع الحضور',
      conditions: { text: 'للاطلاع على شروط المشاركة في محور الأبحاث العلمية', link: 'researchConditions' },
      tracks: [
        { code: 'AC', name: 'مسار أبحاث العلوم الصحية', form: 'research' },
        { code: 'AA', name: 'مسار أبحاث العلوم الأساسية والهندسية', form: 'research' },
        { code: 'AB', name: 'مسار أبحاث العلوم الإنسانية والاجتماعية', form: 'research' }
      ]
    },
    {
      code: 'B', name: 'محور الابتكارات',
      stageQuestion: { label: 'مشاركتي من ضمن مرحلة:', options: ['مرحلة الفكرة', 'مرحلة المشاريع المتقدمة'] },
      tracks: [
        { code: 'BA', name: 'مسار الابتكارات لطلبة مرحلة البكالوريوس', form: 'innovation' },
        { code: 'BB', name: 'مسار الابتكارات لطلبة مرحلة الدراسات العليا', form: 'innovation' }
      ]
    },
    {
      code: 'C', name: 'محور الموهبة والإبداع',
      description: 'يضم محور الموهبة والإبداع مسارات متعددة في المجالات الأدبية والفنية.',
      tracks: [
        { code: 'CD', name: 'مسار الأفلام الوثائقية', form: 'documentary' },
        { code: 'CB', name: 'مسار الإلقاء والخطابة', variants: [
          { id: 'writing', name: 'كتابة الخطبة', form: 'speechWriting' },
          { id: 'delivery', name: 'إلقاء الخطبة', form: 'speechDelivery' }] },
        { code: 'CC', name: 'مسار القصة القصيرة', form: 'story' },
        { code: 'CA', name: 'مسار الرسم والتصوير والأعمال اليدوية', form: 'art' },
        { code: 'CE', name: 'مسار التصميم الجرافيكي', form: null },
        { code: 'CF', name: 'مسار الحرف اليدوية التراثية', form: null }
      ]
    },
    { code: 'S', name: 'المحور الخاص', tracks: [] }
  ];

  var PARTICIPANTS_FIELD = {
    key: 'participants', title: 'بيانات المشاركين', label: 'ملف بيانات المشاركين',
    accept: ['xlsx', 'xls', 'csv', 'pdf', 'doc', 'docx'], error: 'يرجى رفع ملف بيانات المشاركين'
  };

  var GROUP_VALUE = 'مشتركة بين مجموعة طلبة';
  var SINGLE_VALUE = 'طالب/ـة واحد/ة';

  var HEARD = {
    faculty: 'عضو هيئة تدريس',
    email: 'الإعلان عبر البريد الإلكتروني والشاشات',
    x: 'منصة X',
    campaign: 'الحملات التعريفية في الكليات',
    club: 'نادي / مبادرة طلابية',
    other: 'أخرى'
  };

  // Colleges offered for awareness-campaign tracking. Keep `code` stable: reports group by it.
  var CAMPAIGN_COLLEGES = [
    ['ENG', 'كلية الهندسة'], ['SCI', 'كلية العلوم'], ['CCIS', 'كلية علوم الحاسب والمعلومات'],
    ['ARCH', 'كلية العمارة والتخطيط'], ['AGRI', 'كلية علوم الأغذية والزراعة'], ['BUS', 'كلية إدارة الأعمال'],
    ['MED', 'كلية الطب'], ['DENT', 'كلية طب الأسنان'], ['PHARM', 'كلية الصيدلة'],
    ['AMS', 'كلية العلوم الطبية التطبيقية'], ['NURS', 'كلية التمريض'],
    ['EMS', 'كلية الأمير سلطان بن عبدالعزيز للخدمات الطبية الطارئة'],
    ['HSS', 'كلية العلوم الإنسانية والاجتماعية'], ['EDU', 'كلية التربية'], ['LAW', 'كلية الحقوق والعلوم السياسية'],
    ['LANG', 'كلية اللغات وعلومها'], ['TOUR', 'كلية السياحة والآثار'], ['SPORT', 'كلية علوم الرياضة والنشاط البدني'],
    ['ARTS', 'كلية الفنون'], ['APPS', 'كلية الدراسات التطبيقية'], ['APPENG', 'كلية الهندسة التطبيقية'],
    ['APPBUS', 'كلية إدارة الأعمال التطبيقية'], ['APPCS', 'كلية علوم الحاسب التطبيقية']
  ].map(function (c) { return { code: c[0], name: c[1] }; });

  function byProp(list, prop, value) {
    for (var i = 0; i < (list || []).length; i++) if (list[i][prop] === value) return list[i];
    return null;
  }

  /** Resolves category → track → stage/variant. Returns { error } (Arabic) when incomplete or invalid. */
  function resolveSelection(categoryName, trackName, variantId, stageName) {
    var category = byProp(CATEGORIES, 'name', categoryName);
    if (!category) return { error: 'يرجى اختيار المحور' };
    if (category.closed) return { error: 'التسجيل في هذا المحور غير متاح حالياً' };
    var track = null, variant = null, formId = category.form || null;
    if (category.tracks.length) {
      track = byProp(category.tracks, 'name', trackName);
      if (!track) return { error: 'يرجى اختيار المسار', category: category };
      if (track.closed) return { error: 'التسجيل في هذا المسار غير متاح حالياً', category: category };
      formId = track.form || null;
      if (track.variants) {
        variant = byProp(track.variants, 'id', variantId);
        if (!variant) return { error: 'يرجى اختيار نوع المشاركة', category: category, track: track };
        formId = variant.form;
      }
    }
    var stage = '';
    if (category.stageQuestion) {
      if (category.stageQuestion.options.indexOf(stageName) < 0) return { error: 'يرجى اختيار مرحلة المشاركة', category: category, track: track };
      stage = stageName;
    }
    var form = formId ? FORMS[formId] : null;
    return {
      category: category, track: track, variant: variant, stage: stage, form: form,
      fields: form ? form.items.filter(function (i) { return i.type !== 'download'; }) : [],
      categoryCode: category.code,
      trackCode: track ? track.code : category.code,
      trackName: track ? track.name : category.name
    };
  }

  function extensionOf(name) {
    var m = String(name || '').toLowerCase().match(/\.([a-z0-9]+)$/);
    return m ? m[1] : '';
  }

  /** Returns '' when valid, otherwise an Arabic error message. */
  function validateFile(field, file) {
    var ext = extensionOf(file.name);
    var allowed = field.accept.map(function (e) { return e.toUpperCase(); }).join(' / ');
    if (field.accept.indexOf(ext) < 0) return 'صيغة الملف غير مقبولة. الصيغ المقبولة: ' + allowed;
    var type = String(file.type || '').toLowerCase();
    // Some devices report no MIME type; the backend also checks the file signature.
    if (type && type !== 'application/octet-stream' && (MIME[ext] || []).indexOf(type) < 0) return 'نوع الملف لا يطابق صيغته. الصيغ المقبولة: ' + allowed;
    if (!(file.size > 0)) return 'الملف فارغ';
    if (file.size > MAX_FILE_MB * 1024 * 1024) return 'حجم الملف يجب ألا يتجاوز ' + MAX_FILE_MB + ' ميجابايت';
    return '';
  }

  return {
    EMAIL_DOMAINS: EMAIL_DOMAINS, DUPLICATE_SCOPE: DUPLICATE_SCOPE, normalizeEmail: normalizeEmail, isUniversityEmail: isUniversityEmail,
    MAX_FILE_MB: MAX_FILE_MB, MAX_FILES_PER_FIELD: MAX_FILES_PER_FIELD, CHUNK_BYTES: CHUNK_BYTES,
    MIME: MIME, FORMS: FORMS, CATEGORIES: CATEGORIES, PARTICIPANTS_FIELD: PARTICIPANTS_FIELD,
    GROUP_VALUE: GROUP_VALUE, SINGLE_VALUE: SINGLE_VALUE, HEARD: HEARD, CAMPAIGN_COLLEGES: CAMPAIGN_COLLEGES,
    byProp: byProp, resolveSelection: resolveSelection, extensionOf: extensionOf, validateFile: validateFile
  };
})();
