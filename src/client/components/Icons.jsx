import React from 'react'
import {
  IconArrowLeft,
  IconArrowRight,
  IconCheck,
  IconChevronDown,
  IconCompass,
  IconCopy,
  IconDownload,
  IconExternalLink,
  IconMessageCircle,
  IconPlayerPlay,
  IconPlayerStop,
  IconPlus,
  IconSearch,
  IconSparkles,
  IconUpload,
  IconX,
} from '@tabler/icons-react'

function wrap(TablerIcon, defaultSize = 16, defaultStroke = 1.75) {
  return function UnifiedIcon({ size = defaultSize, stroke, className = '', ...rest }) {
    const resolvedStroke = stroke ?? (size <= 12 ? 2 : defaultStroke)
    const cls = className ? `hb-icon ${className}` : 'hb-icon'
    return <TablerIcon size={size} stroke={resolvedStroke} className={cls} aria-hidden="true" {...rest} />
  }
}

export const CompassIcon = wrap(IconCompass, 16, 1.75)
export const PlusIcon = wrap(IconPlus, 16, 1.75)
export const CheckIcon = wrap(IconCheck, 12, 2)
export const SearchIcon = wrap(IconSearch, 16, 1.75)
export const ArrowLeftIcon = wrap(IconArrowLeft, 16, 1.75)
export const ArrowRightIcon = wrap(IconArrowRight, 14, 1.75)
export const ChevronDownIcon = wrap(IconChevronDown, 14, 1.75)
export const StopIcon = wrap(IconPlayerStop, 14, 1.75)
export const PlayIcon = wrap(IconPlayerPlay, 14, 1.75)
export const CopyIcon = wrap(IconCopy, 14, 1.75)
export const DownloadIcon = wrap(IconDownload, 14, 1.75)
export const ExternalIcon = wrap(IconExternalLink, 14, 1.75)
export const ChatIcon = wrap(IconMessageCircle, 14, 1.75)
export const UploadIcon = wrap(IconUpload, 16, 1.75)
export const XIcon = wrap(IconX, 16, 1.75)
export const SparkIcon = wrap(IconSparkles, 14, 1.75)
