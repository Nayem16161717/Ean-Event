import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const imgDir = path.join(root, 'public', 'docs', 'images');
const outHtml = path.join(root, 'public', 'docs', 'Mizan-ERP-Manual-BN-EN-AR.html');

function dataUri(filename) {
  const buf = fs.readFileSync(path.join(imgDir, filename));
  return `data:image/jpeg;base64,${buf.toString('base64')}`;
}

const imgs = {
  install: dataUri('install_pc.jpg'),
  p2p: dataUri('p2p_mesh.jpg'),
  workflow: dataUri('erp_workflow.jpg'),
  rbac: dataUri('rbac_roles.jpg'),
  backup: dataUri('backup_security.jpg'),
};

const chapters = [
  {
    num: '01',
    img: imgs.install,
    imgCap: {
      bn: 'চিত্র ১: একটিমাত্র অফলাইন ইনস্টলার (Mizan-ERP-Setup.exe) USB বা LAN দিয়ে সব কম্পিউটারে ইনস্টল করার প্রক্রিয়া।',
      en: 'Figure 1: Installing the single offline executable (Mizan-ERP-Setup.exe) on Super Admin, Manager, and User PCs via USB or LAN.',
      ar: 'شكل ١: تثبيت ملف التثبيت الواحد دون إنترنت (Mizan-ERP-Setup.exe) على أجهزة المدير الأعلى والمدير والمستخدمين عبر USB أو الشبكة المحلية.',
    },
    title: {
      bn: 'অধ্যায় ১: উইন্ডোজ পিসিতে অফলাইন ইনস্টলেশন (A–Z)',
      en: 'Chapter 1: Offline Windows 10/11 Installation (A–Z)',
      ar: 'الفصل ١: التثبيت دون إنترنت على ويندوز ١٠/١١ (من الألف إلى الياء)',
    },
    bn: [
      '<strong>গুরুত্বপূর্ণ পার্থক্য:</strong> <code>Install-Mizan-ERP-Shortcut.bat</code> ফাইলটি শুধু অনলাইন ব্রাউজার শর্টকাট তৈরি করে। সম্পূর্ণ ১০০% অফলাইন ডেস্কটপ অ্যাপের জন্য <code>Mizan-ERP-Setup-1.0.0-x64.exe</code> ইনস্টলার ব্যবহার করুন (এটি ব্রাউজার ওপেন করে না এবং Node.js ছাড়াই চলে)।',
      '<strong>পদ্ধতি ক (নিজের পিসিতে ১-ক্লিকে .exe তৈরি):</strong> Settings থেকে <code>Mizan-ERP-Source-Package.zip</code> ডাউনলোড করে পুরো <code>Mizan-ERP</code> ফোল্ডারটি extract করুন। ভেতরের <code>Build-Windows-EXE-Installer.bat</code> ফাইলে ডাবল-ক্লিক করুন। Node.js না থাকলে এটি নিজেই Node.js 22 ইনস্টল করবে, Windows symlink এরর এড়িয়ে <code>winCodeSign</code> ক্যাশ তৈরি করবে এবং <code>release\\Mizan-ERP-Setup-1.0.0-x64.exe</code> বানিয়ে দেবে।',
      '<strong>পদ্ধতি খ (GitHub Cloud Build — পিসিতে কিছুই লাগবে না):</strong> <code>Mizan-ERP</code> ফোল্ডারটি একটি ফ্রি Private GitHub রিপোজিটরিতে আপলোড করুন → <strong>Actions</strong> ট্যাবে যান → <strong>Build Windows x64 Installer (.exe)</strong> রান করুন → তৈরি হওয়া <code>.exe</code> আর্টিফ্যাক্ট ডাউনলোড করুন।',
      '<strong>সব পিসিতে ছড়িয়ে দেওয়া:</strong> তৈরি হওয়া একটিমাত্র <code>.exe</code> ফাইল পেনড্রাইভ (USB) বা LAN দিয়ে Super Admin, Manager ও User—সবার Windows 10/11 কম্পিউটারে কপি করে ডাবল-ক্লিক করে অফলাইনে ইনস্টল করুন। প্রতিটি পিসির ডাটা নিরাপদে <code>%APPDATA%\\Mizan ERP\\erp_data\\</code> ফোল্ডারে সংরক্ষিত থাকে।',
    ],
    en: [
      '<strong>Important Distinction:</strong> <code>Install-Mizan-ERP-Shortcut.bat</code> creates a browser shortcut only. For a true 100% offline desktop application, always use <code>Mizan-ERP-Setup-1.0.0-x64.exe</code> (never opens a browser and bundles Node 22 + SQLite inside Electron 35).',
      '<strong>Method A (1-Click Local Build on Windows):</strong> Download <code>Mizan-ERP-Source-Package.zip</code> from Settings, extract the full <code>Mizan-ERP</code> folder, and double-click <code>Build-Windows-EXE-Installer.bat</code>. It installs Node.js 22 if missing, safely prepares <code>winCodeSign</code> without macOS symlinks, and outputs <code>release\\Mizan-ERP-Setup-1.0.0-x64.exe</code>.',
      '<strong>Method B (GitHub Cloud Build — Zero PC Setup):</strong> Upload the extracted <code>Mizan-ERP</code> folder to a free private GitHub repository → open the <strong>Actions</strong> tab → run <strong>Build Windows x64 Installer (.exe)</strong> → download the compiled installer artifact.',
      '<strong>Distribute to Every PC:</strong> Copy that single <code>.exe</code> via USB drive or LAN to Super Admin, Manager, and User computers running Windows 10 or 11. Each computer stores its persistent SQLite database under <code>%APPDATA%\\Mizan ERP\\erp_data\\</code>.',
    ],
    ar: [
      '<strong>ملاحظة هامة:</strong> الملف <code>Install-Mizan-ERP-Shortcut.bat</code> ينشئ اختصارًا للمتصفح فقط. للحصول على تطبيق سطح مكتب يعمل ١٠٠٪ دون إنترنت، استخدم ملف التثبيت <code>Mizan-ERP-Setup-1.0.0-x64.exe</code> (يعمل داخل Electron 35 مع SQLite دون فتح المتصفح).',
      '<strong>الطريقة الأولى (البناء بنقرة واحدة على ويندوز):</strong> نزّل ملف <code>Mizan-ERP-Source-Package.zip</code> من الإعدادات، فك ضغط مجلد <code>Mizan-ERP</code> بالكامل، ثم انقر نقرًا مزدوجًا على <code>Build-Windows-EXE-Installer.bat</code>. يقوم السكربت بتثبيت Node.js 22 تلقائيًا وتجاوز مشكلة روابط winCodeSign لإنتاج <code>release\\Mizan-ERP-Setup-1.0.0-x64.exe</code>.',
      '<strong>الطريقة الثانية (البناء السحابي عبر GitHub):</strong> ارفع مجلد <code>Mizan-ERP</code> إلى مستودع GitHub خاص مجاني ← افتح تبويب <strong>Actions</strong> ← شغّل <strong>Build Windows x64 Installer (.exe)</strong> ← نزّل ملف التثبيت الجاهز.',
      '<strong>التثبيت على جميع الأجهزة:</strong> انسخ ملف <code>.exe</code> الواحد عبر USB أو الشبكة المحلية وثبّته دون إنترنت على أجهزة المدير الأعلى والمدير والمستخدمين. تُحفظ البيانات محليًا في <code>%APPDATA%\\Mizan ERP\\erp_data\\</code>.',
    ],
  },
  {
    num: '02',
    img: imgs.p2p,
    imgCap: {
      bn: 'চিত্র ২: বিটকয়েনের মতো বিকেন্দ্রীভূত P2P Mesh নেটওয়ার্ক — কোনো আলাদা সার্ভার ছাড়াই প্রতিটি পিসি নিজেই ফুল নোড।',
      en: 'Figure 2: Decentralized Peer-to-Peer Mesh — no central server required; every computer holds the full SHA-256 hash-chained SQLite ledger.',
      ar: 'شكل ٢: شبكة الأنداد اللامركزية (P2P Mesh) بدون خادم مركزي؛ كل حاسوب يحتفظ بنسخة كاملة من قاعدة البيانات وسجل SHA-256.',
    },
    title: {
      bn: 'অধ্যায় ২: P2P Mesh নেটওয়ার্ক ও অটোমেটিক সিঙ্ক (সার্ভার ছাড়াই)',
      en: 'Chapter 2: Decentralized P2P Mesh & Auto-Sync (No Central Server)',
      ar: 'الفصل ٢: شبكة الأنداد اللامركزية والمزامنة التلقائية (بدون خادم مركزي)',
    },
    bn: [
      '<strong>কোনো আলাদা সার্ভার নেই:</strong> প্রতিটি ইনস্টল করা কম্পিউটার নিজেই একটি ফুল সার্ভার (Full Node) হিসেবে কাজ করে এবং সম্পূর্ণ কোম্পানির ডাটাবেস ও <strong>SHA-256 hash-chained</strong> লেজার নিজের কাছে রাখে।',
      '<strong>পিসি ১ প্রস্তুত করা (Super Admin):</strong> প্রথম কম্পিউটারে লগইন করে <strong>Sync &amp; Devices</strong> পেজে যান। <strong>Reveal Join Code</strong> থেকে গোপন Join Code কপি করুন এবং <em>This PC Node Address</em> (যেমন <code>http://192.168.1.25:38421</code>) নোট করে রাখুন।',
      '<strong>অন্যান্য পিসি যুক্ত করা:</strong> দ্বিতীয় বা তৃতীয় পিসিতে <strong>Sync &amp; Devices</strong> → <strong>Join Another Company Mesh</strong> ঘরে Join Code পেস্ট করে <strong>Apply Key</strong> চাপুন। এরপর Peer Node URL ঘরে প্রথম পিসির ঠিকানা লিখে <strong>Download Full DB &amp; Join</strong> ক্লিক করুন—মুহূর্তেই সম্পূর্ণ ডাটাবেস ও লেজার ডাউনলোড হয়ে যাবে।',
      '<strong>স্বয়ংক্রিয় আপডেট ও অনলাইন ব্রাঞ্চ:</strong> একই Wi-Fi/LAN-এ <strong>UDP 38422</strong> দিয়ে পিসিগুলো অটো-ডিসকভার করে। যেকোনো পিসিতে লেনদেন (PO, GRN, পেমেন্ট, স্টক) হলেই সেটি SHA-256 ব্লক হিসেবে সব সংযুক্ত পিসিতে অটোমেটিক পৌঁছে যায়। পরে অনলাইনে অন্য শহরের ব্রাঞ্চ যুক্ত করতে সেই পিসির HTTPS/IP ঠিকানা বসিয়ে দিলেই হবে।',
      '<strong>সততা যাচাই (Verify Chain):</strong> <strong>Verify Chain</strong> বাটনে ক্লিক করলে Genesis ব্লক থেকে শেষ ব্লক পর্যন্ত প্রতিটি SHA-256 হ্যাশ ও HMAC সিগনেচার যাচাই হয়। কেউ ডাটাবেস বদলানোর চেষ্টা করলে সাথে সাথেই ধরা পড়ে।',
    ],
    en: [
      '<strong>No Central Server Needed:</strong> Every computer running Mizan ERP is a full node carrying the complete company SQLite database and an immutable <strong>SHA-256 hash-chained ledger</strong>.',
      '<strong>Prepare Node 1 (Super Admin):</strong> Open <strong>Sync &amp; Devices</strong> on your primary PC. Click <strong>Reveal Join Code</strong> to copy the private mesh code, and note <em>This PC Node Address</em> (for example <code>http://192.168.1.25:38421</code>).',
      '<strong>Join Additional PCs:</strong> On every other PC, open <strong>Sync &amp; Devices</strong>, paste the Join Code into <strong>Join Another Company Mesh</strong>, and click <strong>Apply Key</strong>. Then enter Node 1’s URL and click <strong>Download Full DB &amp; Join</strong> to download the entire verified database.',
      '<strong>Automatic Real-Time Replication:</strong> Computers on the same Wi-Fi/LAN auto-discover via <strong>UDP 38422</strong>. Every PO, GRN, payment, stock adjustment, or user update immediately broadcasts as a signed block to all peers—and later works across cities via online HTTPS/IP URLs.',
      '<strong>Tamper Detection:</strong> Click <strong>Verify Chain</strong> anytime to recompute every SHA-256 link and HMAC-SHA256 signature from Genesis to tip. Unauthorized nodes or altered blocks are automatically rejected.',
    ],
    ar: [
      '<strong>بدون خادم مركزي:</strong> يعمل كل جهاز كمبيوتر كعقدة كاملة (Full Node) تحتوي على قاعدة بيانات SQLite الكاملة وسجل كتل غير قابل للتلاعب بتقنية <strong>SHA-256</strong>.',
      '<strong>إعداد الجهاز الأول (المدير الأعلى):</strong> افتح صفحة <strong>المزامنة والأجهزة</strong>، واضغط <strong>Reveal Join Code</strong> لنسخ رمز الانضمام السري، واحفظ عنوان الشبكة المحلية للجهاز مثل <code>http://192.168.1.25:38421</code>.',
      '<strong>ربط الأجهزة الأخرى:</strong> في كل جهاز جديد الصق رمز الانضمام في خانة <strong>Join Another Company Mesh</strong> ثم اضغط <strong>Apply Key</strong>. أدخل عنوان الجهاز الأول واضغط <strong>Download Full DB &amp; Join</strong> لتنزيل كامل قاعدة البيانات والسجل دفعة واحدة.',
      '<strong>تحديث تلقائي محليًا وعبر الإنترنت:</strong> تكتشف الأجهزة بعضها تلقائيًا على نفس الشبكة عبر <strong>UDP 38422</strong>. فور إتمام أي معاملة تُبث ككتلة موقعة إلى جميع الأجهزة، ويمكن لاحقًا ربط الفروع عبر الإنترنت بإضافة روابط HTTPS.',
      '<strong>التحقق من السلامة:</strong> اضغط <strong>Verify Chain</strong> لإعادة فحص جميع روابط SHA-256 وتواقيع HMAC وكشف أي تعديل غير مصرح به فورًا.',
    ],
  },
  {
    num: '03',
    img: imgs.rbac,
    imgCap: {
      bn: 'চিত্র ৩: রোল-ভিত্তিক পারমিশন কাঠামো — সবার কাছে ডাটা থাকলেও কে কী দেখতে বা পরিবর্তন করতে পারবে তা সার্ভার-সাইড RBAC ঠিক করে।',
      en: 'Figure 3: Role-Based Access Control (RBAC) — even though every PC holds the full database, permissions strictly restrict actions on both UI and backend.',
      ar: 'شكل ٣: نظام الصلاحيات (RBAC) — رغم وجود قاعدة البيانات كاملة على كل جهاز، تُطبق الصلاحيات بصرامة على الواجهة والخادم.',
    },
    title: {
      bn: 'অধ্যায় ৩: প্রথম লগইন, ইউজার তৈরি ও রোল পারমিশন (RBAC)',
      en: 'Chapter 3: First Login, User Management & RBAC Hierarchy',
      ar: 'الفصل ٣: تسجيل الدخول الأول وإدارة المستخدمين والصلاحيات',
    },
    bn: [
      '<strong>প্রথমবার Super Admin তৈরি:</strong> একটি নতুন অফলাইন পিসিতে প্রথমবার চালু করলে <em>Initial Super Admin Setup</em> স্ক্রিন দেখাবে। সেখানে আপনার নাম, ইমেইল (যেমন <code>nayeem161617@gmail.com</code>) ও শক্তিশালী পাসওয়ার্ড (কমপক্ষে ৮ অক্ষর) দিয়ে অ্যাকাউন্ট তৈরি করুন।',
      '<strong>Super Admin (সর্বোচ্চ ক্ষমতা):</strong> সব মডিউলে প্রবেশাধিকার, Manager ও User তৈরি/সাসপেন্ড/রিমুভ করা, রোল পারমিশন বদলানো, যেকোনো অর্ডার/পেমেন্ট অনুমোদন বা রিভার্স করা, ব্যাকআপ/রিস্টোর, ডিভাইস রিভোক এবং P2P Join Key পরিচালনা। সিস্টেমে সর্বদা কমপক্ষে ১ জন সক্রিয় Super Admin থাকতেই হবে।',
      '<strong>Manager (দ্বিতীয় সর্বোচ্চ):</strong> সাধারণ ইউজার তৈরি ও পরিচালনা করতে পারেন, কিন্তু কোনো Super Admin-কে মুছতে, ডাউনগ্রেড করতে বা সাসপেন্ড করতে পারেন না। PO তৈরি, অনুমোদন, রিপোর্ট ও অপারেশনাল মনিটরিং করতে পারেন।',
      '<strong>অন্যান্য রোল ও কাস্টম পারমিশন:</strong> <em>Store Keeper</em> (GRN গ্রহণ, স্টক ইস্যু), <em>Accountant</em> (পেমেন্ট ও আর্থিক রিপোর্ট), <em>Procurement</em> (সাপ্লায়ার ও PO), এবং <em>Auditor</em> (শুধু দেখা ও অডিট লগ)। <strong>Users &amp; Roles → Custom Permissions</strong> থেকে যেকোনো নির্দিষ্ট ইউজারকে আলাদাভাবে অনুমতি Grant বা Revoke করা যায়।',
    ],
    en: [
      '<strong>Initial Super Admin Claim:</strong> On a brand-new offline computer, the first launch displays the <em>Initial Super Admin Setup</em> screen. Enter your full name, email/username, and a strong password (min 8 characters). Passwords are stored exclusively as salted <code>scrypt</code> hashes.',
      '<strong>Super Admin (Highest Authority):</strong> Unrestricted control across all modules, creating/managing Managers and Users, modifying role matrices, approving/reversing records, managing backups, revoking devices, and rotating the P2P Join Key. The system always protects the last active Super Admin.',
      '<strong>Manager:</strong> Can create/manage ordinary users, submit and approve purchase orders within authority, and monitor stock, GRNs, and payments. Managers can never modify, suspend, downgrade, or remove a Super Admin.',
      '<strong>Specialized Roles &amp; Overrides:</strong> Preconfigured roles include <em>Store Keeper</em>, <em>Accountant</em>, <em>Procurement</em>, and <em>Auditor</em>. Under <strong>Users &amp; Roles → Custom Permissions</strong>, Super Admin can explicitly Grant or Revoke individual permissions per user.',
    ],
    ar: [
      '<strong>إعداد المدير الأعلى الأول:</strong> عند التشغيل الأول على جهاز جديد دون إنترنت، تظهر شاشة إعداد المدير الأعلى لإنشاء الحساب بكلمة مرور قوية (٨ أحرف على الأقل) تُحفظ مشفرة باستخدام <code>scrypt</code>.',
      '<strong>المدير الأعلى (Super Admin):</strong> صلاحية كاملة على جميع الوحدات، إنشاء وإدارة المديرين والمستخدمين، تعديل الصلاحيات، اعتماد وعكس العمليات، النسخ الاحتياطي، وإدارة مفتاح شبكة P2P. يحمي النظام دائمًا آخر مدير أعلى نشط.',
      '<strong>المدير (Manager):</strong> يمكنه إدارة المستخدمين العاديين، إنشاء واعتماد أوامر الشراء، ومتابعة المخزون والدفعات. لا يمكنه تعديل أو تعطيل أو حذف المدير الأعلى.',
      '<strong>الأدوار التخصصية والاستثناءات:</strong> أدوار جاهزة تشمل أمين المستودع، المحاسب، المشتريات، والمدقق، مع إمكانية منح أو سحب صلاحيات محددة لكل مستخدم عبر <strong>Custom Permissions</strong>.',
    ],
  },
  {
    num: '04',
    img: imgs.workflow,
    imgCap: {
      bn: 'চিত্র ৪: মিজান ইআরপি-তে পণ্য কেনা থেকে শুরু করে স্টক ও পেমেন্ট পর্যন্ত সম্পূর্ণ ৫-ধাপের প্রক্রিয়া।',
      en: 'Figure 4: Complete 5-step ERP cycle — Catalog & Suppliers → Purchase Order → GRN → Inventory Ledger → Payments & Reports.',
      ar: 'شكل ٤: دورة العمل الكاملة من ٥ خطوات: الأصناف والموردون ← أمر الشراء ← استلام البضائع ← المخزون ← المدفوعات والتقارير.',
    },
    title: {
      bn: 'অধ্যায় ৪: সম্পূর্ণ দৈনন্দিন কাজের ফ্লো (Catalog → PO → GRN → Stock → Payment)',
      en: 'Chapter 4: End-to-End Business Workflow',
      ar: 'الفصل ٤: دورة العمل اليومية الكاملة',
    },
    bn: [
      '<strong>ধাপ ১ — সংগঠন, পণ্য ও সাপ্লায়ার:</strong> <strong>Organization</strong> মডিউলে Department, Project, Employee ও Store যোগ করুন। এরপর <strong>Products</strong> মডিউলে SKU, নাম (EN/AR), ইউনিট, দাম, মিনিমাম স্টক লেভেল ও QR কোডসহ পণ্য যোগ করুন এবং <strong>Suppliers</strong>-এ সরবরাহকারীর তথ্য সংরক্ষণ করুন।',
      '<strong>ধাপ ২ — Purchase Order (PO):</strong> <strong>Purchase Orders → New PO</strong> থেকে সাপ্লায়ার, স্টোর ও পণ্য নির্বাচন করে পরিমাণ দিন। PO-তে পণ্যের দাম স্ন্যাপশট হিসেবে ফ্রিজ হয়ে যায় (পরে মূল দাম বদলালেও পুরনো অর্ডার বদলাবে না)। সাবমিট করার পর Manager/Super Admin সেটি <strong>Approve</strong> করবেন।',
      '<strong>ধাপ ৩ — Goods Receiving Note (GRN):</strong> মাল স্টোরে পৌঁছালে <strong>Goods Receiving → Receive Goods</strong> থেকে অনুমোদিত PO সিলেক্ট করুন। আংশিক বা পূর্ণ পরিমাণ, ক্ষতিগ্রস্ত (Damaged) বা বাতিল (Rejected) সংখ্যা লিখুন এবং ডেলিভারি নোট/ইনভয়েস আপলোড করুন। <strong>Confirm</strong> হলেই স্টক অটোমেটিক বেড়ে যাবে। (ভুল হলে <strong>Reverse</strong> দিয়ে অডিট লগসহ সংশোধন করুন।)',
      '<strong>ধাপ ৪ — Payment ও Inventory আলাদা ট্র্যাকিং:</strong> <strong>Payments</strong> মডিউলে PO-এর বিপরীতে আংশিক বা একাধিক কিস্তিতে পেমেন্ট রেকর্ড, অনুমোদন ও সম্পন্ন করুন—পেমেন্ট স্টক সংখ্যা পরিবর্তন করে না, তাই হিসাব সবসময় পরিষ্কার থাকে।',
    ],
    en: [
      '<strong>Step 1 — Setup Org, Catalog &amp; Suppliers:</strong> Add Departments, Projects, Employees, and Stores in <strong>Organization</strong>. Add items with SKU, EN/AR names, unit, price, minimum stock threshold, and auto-generated QR code in <strong>Products</strong>, plus vendor details in <strong>Suppliers</strong>.',
      '<strong>Step 2 — Purchase Orders (PO):</strong> Create POs by picking a supplier, store, and catalog items. Unit prices freeze as a historical snapshot inside the PO so later catalog changes never alter past orders. Submit and route for Manager/Super Admin approval.',
      '<strong>Step 3 — Goods Receiving Notes (GRN):</strong> When stock arrives, open <strong>Goods Receiving</strong> against an approved PO. Enter received, damaged, and rejected quantities (supports partial shipments) and attach invoice/delivery note images or PDFs. Stock increases only upon GRN confirmation, with full idempotency.',
      '<strong>Step 4 — Payments &amp; Stock Control:</strong> Record single, partial, or multiple payments against a PO in <strong>Payments</strong>. Financial settlement is strictly decoupled from physical inventory quantity. Use controlled reversals for corrections with mandatory audit reasons.',
    ],
    ar: [
      '<strong>الخطوة ١ — الهيكل والأصناف والموردون:</strong> أضف الأقسام والمشاريع والموظفين والمستودعات من <strong>Organization</strong>، ثم أضف المنتجات مع رمز SKU ورمز QR والحد الأدنى للمخزون، وسجّل بيانات الموردين.',
      '<strong>الخطوة ٢ — أوامر الشراء (PO):</strong> أنشئ أمر الشراء باختيار المورد والمستودع والأصناف. تُحفظ الأسعار كلقطة ثابتة لا تتأثر بتعديلات الأسعار المستقبلية، ثم يُرسل الأمر للاعتماد.',
      '<strong>الخطوة ٣ — سند استلام البضائع (GRN):</strong> عند وصول الشحنة، سجّل الكمية المستلمة والتالفة والمرفوضة (يدعم الاستلام الجزئي) مع إرفاق الفاتورة أو سند التسليم. يزداد المخزون تلقائيًا فقط عند تأكيد السند.',
      '<strong>الخطوة ٤ — المدفوعات والمخزون:</strong> سجّل الدفعات الكاملة أو الجزئية أو المتعددة في قسم <strong>Payments</strong> بشكل مستقل عن حركة المخزون لضمان دقة الحسابات المالية.',
    ],
  },
  {
    num: '05',
    img: imgs.backup,
    imgCap: {
      bn: 'চিত্র ৫: লোকাল SQLite অটো-ব্যাকআপ, SHA-256 + HMAC নিরাপত্তা এবং সম্পূর্ণ অডিট ট্রেইল।',
      en: 'Figure 5: Atomic SQLite backups (VACUUM INTO), SHA-256/HMAC security, and immutable audit trail.',
      ar: 'شكل ٥: النسخ الاحتياطي الذري لقاعدة SQLite وأمان SHA-256/HMAC وسجل التدقيق الكامل.',
    },
    title: {
      bn: 'অধ্যায় ৫: স্টক ট্রান্সফার, রিপোর্ট, ব্যাকআপ, ভাষা ও সমস্যা সমাধান',
      en: 'Chapter 5: Stock Transfers, Reports, Backup, Language & Troubleshooting',
      ar: 'الفصل ٥: تحويل المخزون والتقارير والنسخ الاحتياطي واللغة وحل المشاكل',
    },
    bn: [
      '<strong>স্টক অ্যাডজাস্টমেন্ট ও ট্রান্সফার:</strong> <strong>Inventory</strong> পেজে স্টক লেজার, লো-স্টক অ্যালার্ট ও কারণসহ অ্যাডজাস্টমেন্ট করুন। <strong>Stock Requests</strong> থেকে ডিপার্টমেন্ট/প্রজেক্টে মাল ইস্যু অথবা এক স্টোর থেকে অন্য স্টোরে ট্রান্সফার করুন।',
      '<strong>রিপোর্ট এক্সপোর্ট (Excel ও PDF):</strong> <strong>Reports</strong> মডিউলে ১৩ ধরনের ব্যবসায়িক রিপোর্ট (স্টক ব্যালেন্স, PO হিস্ট্রি, GRN, পেমেন্ট, সাপ্লায়ার ব্যালেন্স, লো-স্টক ইত্যাদি) এক ক্লিকে Excel (<code>.xlsx</code>) বা PDF আকারে ডাউনলোড করুন।',
      '<strong>ব্যাকআপ ও রিস্টোর:</strong> <strong>Backup</strong> মডিউলে গিয়ে <strong>Create Backup Now</strong> চাপলে SQLite-এর নিরাপদ অ্যাটমিক কপি তৈরি হয়। রিস্টোর করার আগে সিস্টেম নিজেই একটি <em>Pre-Restore</em> নিরাপত্তা ব্যাকআপ রেখে নেয়।',
      '<strong>ইংরেজি ও আরবি (RTL) ভাষা পরিবর্তন:</strong> উপরের ডানদিকের ভাষা বাটনে ক্লিক করে সাথে সাথে <strong>English (LTR)</strong> অথবা <strong>العربية (RTL)</strong> মোডে পরিবর্তন করুন।',
      '<strong>সাধারণ সমস্যার সমাধান:</strong> (১) <em>react-is missing</em> দেখালে নতুন zip ব্যবহার করুন বা <code>npm install react-is --legacy-peer-deps</code> চালান। (২) <em>winCodeSign symlink</em> এরর হলে <code>Build-Windows-EXE-Installer.bat</code>-এ Right-Click → <strong>Run as administrator</strong> দিন অথবা আপডেটেড zip নিন। (৩) পিয়ার কানেক্ট না হলে উভয় পিসি একই Join Code ব্যবহার করছে কিনা ও Windows Firewall-এ পোর্ট <code>38421</code> (TCP) ও <code>38422</code> (UDP) অনুমোদিত কিনা চেক করুন।',
    ],
    en: [
      '<strong>Inventory Adjustments &amp; Transfers:</strong> View the full movement ledger, low-stock alerts, and perform reasoned adjustments in <strong>Inventory</strong>. Use <strong>Stock Requests</strong> for approved department/project issues and store-to-store transfers.',
      '<strong>Reports &amp; Exports:</strong> Open <strong>Reports</strong> for 13 operational and financial reports (inventory valuation, PO status, GRN summary, supplier payables, payment ledger, etc.) exportable to Excel (<code>.xlsx</code>) and PDF.',
      '<strong>Atomic Backup &amp; Safe Restore:</strong> Create instant SQLite backups via <strong>Backup</strong> (uses <code>VACUUM INTO</code> for consistency). Every restore automatically creates a safety <em>pre-restore</em> snapshot first.',
      '<strong>English &amp; Arabic RTL Switching:</strong> Click the language toggle in the top header to switch smoothly between English (LTR) and Arabic (proper RTL mirroring).',
      '<strong>Quick Troubleshooting:</strong> (1) <em>react-is error:</em> run <code>npm install react-is --legacy-peer-deps</code> or use the latest zip. (2) <em>winCodeSign symlink error:</em> run <code>Build-Windows-EXE-Installer.bat</code> as Administrator or use the updated zip (skips macOS symlinks automatically). (3) <em>Peer unreachable:</em> verify both PCs share the exact Join Code and allow TCP <code>38421</code> &amp; UDP <code>38422</code> in Windows Firewall.',
    ],
    ar: [
      '<strong>تعديل وتحويل المخزون:</strong> راجع دفتر حركة المخزون وتنبيهات النفاد في <strong>Inventory</strong>، واستخدم <strong>Stock Requests</strong> لصرف المواد للأقسام/المشاريع أو التحويل بين المستودعات بعد الاعتماد.',
      '<strong>التقارير والتصدير:</strong> يضم قسم <strong>Reports</strong> ١٣ تقريرًا ماليًا ومخزنيًا قابلة للتصدير بنقرة واحدة إلى Excel (<code>.xlsx</code>) وPDF.',
      '<strong>النسخ الاحتياطي والاستعادة الآمنة:</strong> أنشئ نسخًا ذرية لقاعدة SQLite من قسم <strong>Backup</strong>، ويحتفظ النظام تلقائيًا بنسخة أمان قبل أي عملية استعادة.',
      '<strong>تبديل اللغة (إنجليزي / عربي RTL):</strong> استخدم زر اللغة في الشريط العلوي للتبديل الفوري بين الإنجليزية والعربية باتجاه RTL الكامل.',
      '<strong>حل المشكلات الشائعة:</strong> (١) خطأ <em>react-is</em>: شغّل <code>npm install react-is --legacy-peer-deps</code> أو استخدم الحزمة المحدثة. (٢) خطأ <em>winCodeSign</em>: شغّل ملف البناء كمسؤول أو استخدم النسخة المحدثة. (٣) تعذر اتصال الأنداد: تأكد من تطابق رمز الانضمام وفتح المنفذين <code>38421</code> (TCP) و<code>38422</code> (UDP) في جدار حماية ويندوز.',
    ],
  },
];

const chapterHtml = chapters
  .map(
    (c) => `
  <section class="chapter">
    <div class="chapter-header">
      <div class="chapter-num">CHAPTER ${c.num}</div>
      <h2 class="tr-bn" lang="bn">${c.title.bn}</h2>
      <h2 class="tr-en" lang="en">${c.title.en}</h2>
      <h2 class="tr-ar" lang="ar" dir="rtl">${c.title.ar}</h2>
    </div>

    <figure class="diagram">
      <img src="${c.img}" alt="Mizan ERP Chapter ${c.num} Illustration" />
      <figcaption>
        <div class="tr-bn" lang="bn">${c.imgCap.bn}</div>
        <div class="tr-en" lang="en">${c.imgCap.en}</div>
        <div class="tr-ar" lang="ar" dir="rtl">${c.imgCap.ar}</div>
      </figcaption>
    </figure>

    <div class="lang-grid">
      <div class="lang-box bn-box tr-bn" lang="bn">
        <div class="lang-badge">বাংলা (Bengali)</div>
        <ul>${c.bn.map((li) => `<li>${li}</li>`).join('')}</ul>
      </div>
      <div class="lang-box en-box tr-en" lang="en">
        <div class="lang-badge">English</div>
        <ul>${c.en.map((li) => `<li>${li}</li>`).join('')}</ul>
      </div>
      <div class="lang-box ar-box tr-ar" lang="ar" dir="rtl">
        <div class="lang-badge">العربية (Arabic)</div>
        <ul>${c.ar.map((li) => `<li>${li}</li>`).join('')}</ul>
      </div>
    </div>
  </section>`
  )
  .join('\n');

const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Mizan ERP — Complete A-to-Z Illustrated Guide (বাংলা · English · العربية)</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Noto+Sans+Arabic:wght@400;600;700&family=Noto+Sans+Bengali:wght@400;600;700&display=swap" rel="stylesheet" />
  <style>
    @page {
      size: A4;
      margin: 12mm;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 0;
      background: #f1f5f9;
      color: #0f172a;
      font-family: 'Inter', 'Noto Sans Bengali', 'Noto Sans Arabic', system-ui, sans-serif;
      line-height: 1.55;
      font-size: 13px;
    }
    [lang="bn"] { font-family: 'Noto Sans Bengali', 'Inter', sans-serif; }
    [lang="ar"] { font-family: 'Noto Sans Arabic', 'Inter', sans-serif; text-align: right; }

    .toolbar {
      position: sticky;
      top: 0;
      z-index: 100;
      background: #0f172a;
      color: #f8fafc;
      padding: 10px 20px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      border-bottom: 1px solid #1e293b;
    }
    .toolbar-title { font-weight: 600; font-size: 14px; }
    .toolbar-actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
    .btn {
      border: 1px solid #334155;
      background: #1e293b;
      color: #f8fafc;
      padding: 6px 12px;
      border-radius: 6px;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
    }
    .btn:hover { background: #334155; }
    .btn.active { background: #1d4ed8; border-color: #2563eb; }
    .btn-pdf {
      background: #059669;
      border-color: #047857;
      font-weight: 600;
      padding: 7px 14px;
    }
    .btn-pdf:hover { background: #047857; }

    .page-wrap {
      max-width: 960px;
      margin: 18px auto;
      padding: 0 14px 40px;
    }

    .cover {
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-top: 6px solid #1d4ed8;
      border-radius: 8px;
      padding: 36px 32px;
      margin-bottom: 20px;
      break-after: page;
    }
    .cover-kicker {
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      color: #1d4ed8;
      margin-bottom: 10px;
    }
    .cover h1 { margin: 4px 0; font-size: 26px; line-height: 1.25; color: #0f172a; }
    .cover h1[lang="bn"] { font-size: 23px; }
    .cover h1[lang="ar"] { font-size: 23px; }
    .cover-sub {
      margin-top: 16px;
      padding-top: 16px;
      border-top: 1px solid #e2e8f0;
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 12px;
      font-size: 12px;
      color: #475569;
    }
    .toc {
      margin-top: 22px;
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 6px;
      padding: 16px 20px;
    }
    .toc h3 { margin: 0 0 10px; font-size: 13px; text-transform: uppercase; letter-spacing: 0.06em; color: #334155; }
    .toc-item {
      display: flex;
      justify-content: space-between;
      gap: 12px;
      padding: 5px 0;
      border-bottom: 1px dashed #cbd5e1;
      font-size: 12px;
    }
    .toc-item:last-child { border-bottom: none; }

    .chapter {
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      padding: 24px 26px;
      margin-bottom: 20px;
      break-inside: avoid;
      break-after: page;
    }
    .chapter:last-child { break-after: auto; }
    .chapter-header {
      border-bottom: 2px solid #0f172a;
      padding-bottom: 10px;
      margin-bottom: 14px;
    }
    .chapter-num {
      font-size: 11px;
      font-weight: 700;
      color: #1d4ed8;
      letter-spacing: 0.1em;
    }
    .chapter-header h2 {
      margin: 4px 0;
      font-size: 17px;
      line-height: 1.3;
      color: #0f172a;
    }

    .diagram {
      margin: 12px 0 16px;
      border: 1px solid #e2e8f0;
      border-radius: 6px;
      overflow: hidden;
      background: #ffffff;
      break-inside: avoid;
    }
    .diagram img {
      display: block;
      width: 100%;
      max-height: 240px;
      object-fit: contain;
      background: #ffffff;
      padding: 6px;
    }
    .diagram figcaption {
      background: #f8fafc;
      border-top: 1px solid #e2e8f0;
      padding: 8px 12px;
      font-size: 11px;
      color: #475569;
    }

    .lang-grid {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .lang-box {
      border: 1px solid #e2e8f0;
      border-radius: 6px;
      padding: 10px 14px;
      break-inside: avoid;
    }
    .bn-box { border-left: 4px solid #059669; background: #fcfefd; }
    .en-box { border-left: 4px solid #1d4ed8; background: #fcfdff; }
    .ar-box { border-right: 4px solid #d97706; background: #fffefb; }
    .lang-badge {
      font-size: 11px;
      font-weight: 700;
      color: #334155;
      margin-bottom: 6px;
      letter-spacing: 0.03em;
    }
    .lang-box ul { margin: 0; padding-inline-start: 18px; }
    .lang-box li { margin-bottom: 5px; font-size: 12px; }
    code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 11px;
      background: #f1f5f9;
      padding: 1px 4px;
      border-radius: 3px;
      color: #0f172a;
      direction: ltr;
      unicode-bidi: isolate;
    }

    body[data-lang="bn"] .tr-en,
    body[data-lang="bn"] .tr-ar { display: none !important; }
    body[data-lang="en"] .tr-bn,
    body[data-lang="en"] .tr-ar { display: none !important; }
    body[data-lang="ar"] .tr-bn,
    body[data-lang="ar"] .tr-en { display: none !important; }

    .footer-note {
      text-align: center;
      font-size: 11px;
      color: #64748b;
      margin-top: 12px;
    }

    @media print {
      body { background: #ffffff; }
      .no-print { display: none !important; }
      .page-wrap { max-width: 100%; margin: 0; padding: 0; }
      .cover, .chapter { border: none; padding: 6px 0; margin: 0; border-radius: 0; }
      .diagram img { max-height: 220px; }
    }
  </style>
</head>
<body data-lang="all">
  <div class="toolbar no-print">
    <div class="toolbar-title">Mizan ERP v1.0.0 — A-to-Z Illustrated Manual (বাংলা · English · العربية)</div>
    <div class="toolbar-actions">
      <button class="btn active" onclick="setMode('all', this)">All 3 Languages</button>
      <button class="btn" onclick="setMode('bn', this)">বাংলা</button>
      <button class="btn" onclick="setMode('en', this)">English</button>
      <button class="btn" onclick="setMode('ar', this)">العربية</button>
      <button class="btn btn-pdf" onclick="window.print()">Save / Print as PDF</button>
    </div>
  </div>

  <div class="page-wrap">
    <section class="cover">
      <div class="cover-kicker">MIZAN ERP v1.0.0 · OFFLINE-FIRST DECENTRALIZED DESKTOP ERP</div>
      <h1 class="tr-bn" lang="bn">মিজান ইআরপি — ছবিসহ সম্পূর্ণ ব্যবহার নির্দেশিকা (A–Z)</h1>
      <h1 class="tr-en" lang="en">Mizan ERP — Complete A-to-Z Illustrated User Manual</h1>
      <h1 class="tr-ar" lang="ar" dir="rtl">نظام ميزان ERP — الدليل المصور الشامل من الألف إلى الياء</h1>

      <div class="cover-sub">
        <div class="tr-bn" lang="bn">
          <strong>অন্তর্ভুক্ত:</strong> অফলাইন Windows .exe ইনস্টলেশন, সার্ভারবিহীন P2P Mesh ও SHA-256 লেজার, Super Admin/Manager/User RBAC, PO → GRN → স্টক → পেমেন্ট, রিপোর্ট, ব্যাকআপ ও সমস্যা সমাধান।
        </div>
        <div class="tr-en" lang="en">
          <strong>Includes:</strong> Offline Windows .exe installation, serverless P2P Mesh &amp; SHA-256 hash-chained ledger, RBAC hierarchy, PO → GRN → Stock → Payment workflow, reports, atomic backups &amp; troubleshooting.
        </div>
        <div class="tr-ar" lang="ar" dir="rtl">
          <strong>يشمل:</strong> التثبيت دون إنترنت، شبكة P2P اللامركزية وسجل SHA-256، صلاحيات المستخدمين، دورة الشراء والاستلام والمخزون والمدفوعات، التقارير والنسخ الاحتياطي وحل المشكلات.
        </div>
      </div>

      <div class="toc">
        <h3>Contents · সূচিপত্র · المحتويات</h3>
        <div class="toc-item"><span>01 — Offline Windows 10/11 Installation (.exe)</span><span>অফলাইন ইনস্টলেশন · التثبيت دون إنترنت</span></div>
        <div class="toc-item"><span>02 — Decentralized P2P Mesh &amp; Hash-Chain Auto-Sync</span><span>P2P নেটওয়ার্ক সিঙ্ক · شبكة الأنداد</span></div>
        <div class="toc-item"><span>03 — First Login, Users &amp; RBAC Hierarchy</span><span>ইউজার ও পারমিশন · الصلاحيات والمستخدمون</span></div>
        <div class="toc-item"><span>04 — Daily ERP Workflow (Catalog → PO → GRN → Payment)</span><span>দৈনন্দিন কাজের ফ্লো · دورة العمل</span></div>
        <div class="toc-item"><span>05 — Stock Transfers, Reports, Backup, RTL &amp; FAQ</span><span>রিপোর্ট, ব্যাকআপ ও সমাধান · التقارير والنسخ</span></div>
      </div>

      <p class="footer-note no-print" style="margin-top: 24px;">
        Tip: Click the green <strong>Save / Print as PDF</strong> button above (or press <strong>Ctrl + P</strong>) and choose <strong>Save as PDF</strong> to save a crisp A4 PDF copy with perfectly shaped Bengali, English, and Arabic script + all 5 diagrams.
      </p>
    </section>

    ${chapterHtml}

    <div class="footer-note">
      Mizan ERP v1.0.0 · Local-First SQLite + Decentralized SHA-256 P2P Mesh · Works 100% Offline (Windows 10 / 11 x64)
    </div>
  </div>

  <script>
    function setMode(mode, btn) {
      document.body.setAttribute('data-lang', mode);
      document.querySelectorAll('.toolbar .btn:not(.btn-pdf)').forEach(b => b.classList.remove('active'));
      if (btn) btn.classList.add('active');
    }
  </script>
</body>
</html>`;

fs.mkdirSync(path.dirname(outHtml), { recursive: true });
fs.writeFileSync(outHtml, html, 'utf8');
const sizeKb = Math.round(fs.statSync(outHtml).size / 1024);
console.log(`Generated ${outHtml} (${sizeKb} KB) with 5 embedded illustrations.`);
