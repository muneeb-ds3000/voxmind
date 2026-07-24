import {
  FileText,
  FileType2,
  Image as ImageIcon,
  Presentation,
  ScanText,
} from 'lucide-react';

import type { FileCategory, FileType } from '@/types/api';

/**
 * A small type glyph for file cards and rows.
 *
 * Keyed off category first (an image is an image whatever its extension), then
 * the specific document type, so a scanned PDF reads as "scanned" rather than
 * as an ordinary PDF.
 */
export function FileTypeIcon({
  fileType,
  category,
  className = 'size-5',
}: {
  fileType: FileType;
  category: FileCategory;
  className?: string;
}) {
  if (category === 'IMAGE') return <ImageIcon className={className} aria-hidden="true" />;
  if (category === 'SCANNED_PDF') return <ScanText className={className} aria-hidden="true" />;
  if (fileType === 'PPTX' || fileType === 'PPT')
    return <Presentation className={className} aria-hidden="true" />;
  if (fileType === 'DOCX' || fileType === 'DOC')
    return <FileType2 className={className} aria-hidden="true" />;
  return <FileText className={className} aria-hidden="true" />;
}
