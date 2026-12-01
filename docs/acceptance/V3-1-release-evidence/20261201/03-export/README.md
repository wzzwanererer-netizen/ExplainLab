# 四种导出样本打开记录

样本从原始验收目录按字节复制，全部 SHA-256 一致。[SHA-256 清单](sha256.txt) · [生成日志](electron-exports.log) · [格式打开日志](format-validation.log) · [Office 原生打开日志](office-open.log)

| 样本 | 大小和格式 | 打开记录 |
| --- | --- | --- |
| [PDF](exports/knowledge.pdf) | 96,594 B，PDF 1.4，A4 1 页 | Poppler 渲染成功，正文标记可读。[页面](rendered/pdf-page-1.png) |
| [PPTX](exports/knowledge.pptx) | 7,142 B，OOXML PresentationML，16:9、3 页 | Microsoft PowerPoint 16.0 打开。[第 1 页](rendered/slide-1.png) · [第 2 页](rendered/slide-2.png) · [第 3 页](rendered/slide-3.png) |
| [DOCX](exports/knowledge.docx) | 2,105 B，OOXML WordprocessingML，1 页 | Microsoft Word 16.0 打开，读到样本标题。[页面](rendered/word-page-1.png) |
| [PNG 知识长图](exports/knowledge.png) | 53,429 B，1290 × 1509 px，RGB | Pillow 完整解码，含实际图像内容。 |
