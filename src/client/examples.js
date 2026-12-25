// Curated, read-only examples. Opening one never submits a task or runs a model.
import weekly from './art/weekly.webp'
import paper from './art/paper.webp'
import service from './art/service.webp'

import { exampleSpecs } from '../host/example-specs.js'

const images = { weekly, paper, service }
export const examples = exampleSpecs.map(item => ({ ...item, image: images[item.art] }))
