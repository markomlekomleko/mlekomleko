/** Original laboratory PDFs and previews of every page, newest reports first. */
export type ReportPage = { src: string; width: number; height: number };
export type LabReport = ReportPage & { label: string; pdf?: string; pages?: readonly ReportPage[] };

export const labReports: readonly LabReport[] = [
  {
    src: "/images/analize/2026-12-10-zavod-za-mlekarstvo-1638-1.png",
    width: 1075,
    height: 1520,
    label: "Zavod za mlekarstvo · Sirovo kravlje mleko · 10.12.2026.",
    pdf: "/analize/2026-12-10-zavod-za-mlekarstvo-1638.pdf",
    pages: [
      { src: "/images/analize/2026-12-10-zavod-za-mlekarstvo-1638-1.png", width: 1075, height: 1520 },
      { src: "/images/analize/2026-12-10-zavod-za-mlekarstvo-1638-2.png", width: 1075, height: 1520 },
      { src: "/images/analize/2026-12-10-zavod-za-mlekarstvo-1638-3.png", width: 1075, height: 1520 },
    ],
  },
  {
    "src": "/images/analize/2026-10-19-nivs-02-5875-1.png",
    "width": 918,
    "height": 1188,
    "label": "NIVS · 02-5875 · 19.10.2026.",
    "pdf": "/analize/2026-10-19-nivs-02-5875.pdf",
    "pages": [
      {
        "src": "/images/analize/2026-10-19-nivs-02-5875-1.png",
        "width": 918,
        "height": 1188
      },
      {
        "src": "/images/analize/2026-10-19-nivs-02-5875-2.png",
        "width": 918,
        "height": 1188
      }
    ]
  },
  {
    "src": "/images/analize/2026-10-15-somatske-celije-02-1562-1.png",
    "width": 893,
    "height": 1263,
    "label": "Somatske ćelije · 02-1562 · 15.10.2026.",
    "pdf": "/analize/2026-10-15-somatske-celije-02-1562.pdf",
    "pages": [
      {
        "src": "/images/analize/2026-10-15-somatske-celije-02-1562-1.png",
        "width": 893,
        "height": 1263
      }
    ]
  },
  {
    "src": "/images/analize/2026-09-28-nivs-02-5490-1.png",
    "width": 893,
    "height": 1264,
    "label": "NIVS · 02-5490 · 28.09.2026.",
    "pdf": "/analize/2026-09-28-nivs-02-5490.pdf",
    "pages": [
      {
        "src": "/images/analize/2026-09-28-nivs-02-5490-1.png",
        "width": 893,
        "height": 1264
      },
      {
        "src": "/images/analize/2026-09-28-nivs-02-5490-2.png",
        "width": 893,
        "height": 1264
      }
    ]
  },
  {
    "src": "/images/analize/2026-09-25-somatske-celije-02-1495-1.png",
    "width": 893,
    "height": 1263,
    "label": "Somatske ćelije · 02-1495 · 25.09.2026.",
    "pdf": "/analize/2026-09-25-somatske-celije-02-1495.pdf",
    "pages": [
      {
        "src": "/images/analize/2026-09-25-somatske-celije-02-1495-1.png",
        "width": 893,
        "height": 1263
      }
    ]
  },
  {
    "src": "/images/analize/2026-07-27-nivs-02-4282-1.png",
    "width": 893,
    "height": 1264,
    "label": "NIVS · 02-4282 · 27.07.2026.",
    "pdf": "/analize/2026-07-27-nivs-02-4282.pdf",
    "pages": [
      {
        "src": "/images/analize/2026-07-27-nivs-02-4282-1.png",
        "width": 893,
        "height": 1264
      },
      {
        "src": "/images/analize/2026-07-27-nivs-02-4282-2.png",
        "width": 893,
        "height": 1264
      }
    ]
  },
  {
    "src": "/images/analize/2026-07-27-somatske-celije-02-1121-1.png",
    "width": 893,
    "height": 1263,
    "label": "Somatske ćelije · 02-1121 · 27.07.2026.",
    "pdf": "/analize/2026-07-27-somatske-celije-02-1121.pdf",
    "pages": [
      {
        "src": "/images/analize/2026-07-27-somatske-celije-02-1121-1.png",
        "width": 893,
        "height": 1263
      }
    ]
  }
];
