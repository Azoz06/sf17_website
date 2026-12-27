/**
 * Public page configuration. Do NOT put any secret here: everything in this file is visible to visitors.
 */
window.SF17_CONFIG = {
  // Web app URL of the deployed backend (ends with /exec). If left empty, the page reads
  // config/appConfig/registrationApiUrl from the Realtime Database.
  apiUrl: 'https://script.google.com/macros/s/AKfycbxHgzL3zFHgyQrmC_X-WrLpVOf7AGzvZD85mbJo37UQhajjZ1ekYsZTR_jsPELPo4qu/exec',

  // Document links. Leave '' until the document exists: the page then shows it as not yet available.
  links: {
    participants: '',          // نموذج بيانات المشاركين
    researchConditions: '',    // شروط المشاركة في محور الأبحاث العلمية

    // Research tracks (each has its own documents)
    AC: { cover: '', submissionAr: '', submissionEn: '', poster: '' }, // العلوم الصحية
    AA: { cover: '', submissionAr: '', submissionEn: '', poster: '' }, // العلوم الأساسية والهندسية
    AB: { cover: '', submissionAr: '', submissionEn: '', poster: '' }, // العلوم الإنسانية والاجتماعية

    // Innovation tracks
    BA: { cover: '', report: '', presentation: '' }, // البكالوريوس
    BB: { cover: '', report: '', presentation: '' }, // الدراسات العليا

    // Talent & creativity
    CD: { cover: '' },                               // الأفلام الوثائقية
    CB: { writing: { cover: '' }, delivery: { cover: '' } }, // الإلقاء والخطابة
    CC: { cover: '' },                               // القصة القصيرة
    CA: { cover: '' }                                // الرسم والتصوير والأعمال اليدوية
  }
};

