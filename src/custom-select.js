/**
 * Progressive enhancement for native <select> elements.
 *
 * The native select stays in the DOM as the source of truth (so existing
 * `.value` reads/writes and programmatic option updates keep working), while a
 * styled, accessible combobox button and a top-layer listbox replace the
 * browser's native dropdown.
 */

const instances = new WeakMap()
let openInstance = null
let idCounter = 0

const nativeValue = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')
const nativeDisabled = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'disabled')

class CustomSelect {
  constructor(select) {
    this.select = select
    this.id = select.id || `custom-select-${++idCounter}`
    this.buttonId = `${this.id}-button`
    this.listboxId = `${this.id}-options`
    // A popover inside a modal dialog must live in that dialog's top-layer
    // subtree; otherwise the dialog's inert backdrop blocks interaction.
    this.portal = select.closest('dialog') || document.body
    this.isOpen = false
    this.options = []
    this.activeIndex = -1
    this.optionNodes = []
    this.typeahead = ''
    this.typeaheadTimer = null
    this.build()
    this.overrideNativeAccessors()
    this.observe()
    this.refresh()
  }

  build() {
    const labelText = this.resolveLabelText()

    const wrapper = document.createElement('div')
    wrapper.className = 'custom-select'
    wrapper.dataset.selectFor = this.id

    const button = document.createElement('button')
    button.type = 'button'
    button.id = this.buttonId
    button.className = 'custom-select-button'
    button.setAttribute('role', 'combobox')
    button.setAttribute('aria-haspopup', 'listbox')
    button.setAttribute('aria-expanded', 'false')
    button.setAttribute('aria-controls', this.listboxId)
    button.setAttribute('aria-label', labelText)

    const label = document.createElement('span')
    label.className = 'custom-select-label'
    const chevron = document.createElement('span')
    chevron.className = 'custom-select-chevron'
    chevron.setAttribute('aria-hidden', 'true')
    button.append(label, chevron)
    wrapper.appendChild(button)

    this.select.insertAdjacentElement('afterend', wrapper)
    this.select.classList.add('custom-select-native')
    this.select.tabIndex = -1
    this.select.setAttribute('aria-hidden', 'true')

    const panel = document.createElement('div')
    panel.id = this.listboxId
    panel.className = 'custom-select-panel'
    panel.setAttribute('role', 'listbox')
    panel.setAttribute('aria-label', labelText)
    panel.setAttribute('popover', 'manual')
    panel.hidden = true
    this.portal.appendChild(panel)

    this.wrapper = wrapper
    this.button = button
    this.labelEl = label
    this.panel = panel
    this.usePopover = typeof panel.showPopover === 'function'

    this.onButtonClick = () => {
      if (this.isOpen) this.closePanel()
      else this.openPanel()
    }
    this.onButtonKeydown = (event) => this.handleKeydown(event)
    this.onDocumentPointerDown = (event) => {
      if (!this.isOpen) return
      if (this.panel.contains(event.target) || this.button.contains(event.target)) return
      this.closePanel()
    }
    this.onViewportChange = () => {
      if (this.isOpen) this.positionPanel()
    }

    button.addEventListener('click', this.onButtonClick)
    button.addEventListener('keydown', this.onButtonKeydown)
  }

  resolveLabelText() {
    const explicit = this.select.getAttribute('aria-label')
    if (explicit) return explicit
    const wrappingLabel = this.select.closest('label')
    if (wrappingLabel) {
      const span = Array.from(wrappingLabel.children).find((child) => child.tagName === 'SPAN')
      if (span?.textContent?.trim()) return span.textContent.trim()
    }
    if (this.select.id) {
      const explicitLabel = document.querySelector(`label[for="${CSS.escape(this.select.id)}"]`)
      if (explicitLabel?.textContent?.trim()) return explicitLabel.textContent.trim()
    }
    return this.select.getAttribute('title') || '选择选项'
  }

  overrideNativeAccessors() {
    const self = this
    Object.defineProperty(this.select, 'value', {
      configurable: true,
      enumerable: true,
      get() {
        return nativeValue.get.call(this)
      },
      set(value) {
        nativeValue.set.call(this, value)
        self.refresh()
      },
    })
    Object.defineProperty(this.select, 'disabled', {
      configurable: true,
      enumerable: true,
      get() {
        return nativeDisabled.get.call(this)
      },
      set(value) {
        nativeDisabled.set.call(this, value)
        self.refresh()
      },
    })
  }

  observe() {
    this.observer = new MutationObserver(() => this.refresh())
    this.observer.observe(this.select, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['disabled', 'label'],
    })
  }

  refresh() {
    this.options = Array.from(this.select.options).map((option, index) => ({
      index,
      value: option.value,
      label: (option.textContent || option.label || '').trim(),
      disabled: Boolean(option.disabled),
    }))
    const selected =
      this.select.selectedIndex >= 0 ? this.options[this.select.selectedIndex] || null : null

    this.labelEl.textContent = selected ? selected.label : this.options.length > 0 ? '请选择' : '暂无选项'
    this.labelEl.classList.toggle('is-placeholder', !selected)
    this.button.disabled = Boolean(this.select.disabled) || this.options.length === 0
    this.button.title = selected ? selected.label : ''

    if (this.isOpen) {
      if (this.options.length === 0) {
        this.closePanel({ restoreFocus: true })
        return
      }
      this.renderOptions()
      this.positionPanel()
    }
  }

  firstEnabledIndex() {
    return this.options.findIndex((option) => !option.disabled)
  }

  lastEnabledIndex() {
    for (let index = this.options.length - 1; index >= 0; index -= 1) {
      if (!this.options[index].disabled) return index
    }
    return -1
  }

  selectedOptionIndex() {
    return this.options.findIndex((option) => option.index === this.select.selectedIndex)
  }

  openPanel() {
    if (this.isOpen || this.button.disabled) return
    if (openInstance && openInstance !== this) openInstance.closePanel()
    openInstance = this
    this.isOpen = true
    this.button.setAttribute('aria-expanded', 'true')
    this.panel.hidden = false
    if (this.usePopover) {
      try {
        this.panel.showPopover()
      } catch {
        this.usePopover = false
      }
    }
    if (!this.usePopover) this.panel.classList.add('is-fallback-open')

    this.renderOptions()
    const selectedIndex = this.selectedOptionIndex()
    const initialIndex =
      selectedIndex >= 0 && !this.options[selectedIndex]?.disabled
        ? selectedIndex
        : this.firstEnabledIndex()
    this.setActive(initialIndex, { scroll: false })
    this.positionPanel()

    document.addEventListener('pointerdown', this.onDocumentPointerDown, true)
    window.addEventListener('resize', this.onViewportChange)
    window.addEventListener('scroll', this.onViewportChange, true)
  }

  closePanel({ restoreFocus = false } = {}) {
    if (!this.isOpen) return
    this.isOpen = false
    this.button.setAttribute('aria-expanded', 'false')
    this.button.removeAttribute('aria-activedescendant')
    if (this.usePopover) {
      try {
        if (this.panel.matches(':popover-open')) this.panel.hidePopover()
      } catch {
        // The panel may already be detached from the top layer.
      }
    }
    this.panel.classList.remove('is-fallback-open')
    this.panel.hidden = true
    document.removeEventListener('pointerdown', this.onDocumentPointerDown, true)
    window.removeEventListener('resize', this.onViewportChange)
    window.removeEventListener('scroll', this.onViewportChange, true)
    if (openInstance === this) openInstance = null
    if (restoreFocus) this.button.focus({ preventScroll: true })
  }

  renderOptions() {
    this.panel.replaceChildren()
    this.optionNodes = []
    if (this.options.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'custom-select-empty'
      empty.textContent = '暂无可选项'
      this.panel.appendChild(empty)
      return
    }
    this.options.forEach((option, index) => {
      const node = document.createElement('button')
      node.type = 'button'
      node.id = `${this.listboxId}-option-${index}`
      node.className = 'custom-select-option'
      node.dataset.value = option.value
      node.setAttribute('role', 'option')
      node.setAttribute('aria-selected', String(option.index === this.select.selectedIndex))
      node.disabled = option.disabled
      if (option.index === this.select.selectedIndex) node.classList.add('is-selected')
      if (index === this.activeIndex) node.classList.add('is-active')

      const check = document.createElement('span')
      check.className = 'option-check'
      check.setAttribute('aria-hidden', 'true')
      const label = document.createElement('span')
      label.className = 'custom-select-option-label'
      label.textContent = option.label
      node.append(check, label)

      node.addEventListener('click', (event) => {
        event.preventDefault()
        event.stopPropagation()
        this.selectOption(index)
      })
      node.addEventListener('pointermove', () => {
        if (!option.disabled && this.activeIndex !== index) this.setActive(index, { scroll: false })
      })
      this.optionNodes.push(node)
      this.panel.appendChild(node)
    })
    this.syncActiveDescendant()
  }

  setActive(index, { scroll = true } = {}) {
    if (index < 0 || index >= this.options.length) {
      this.activeIndex = -1
      this.optionNodes.forEach((node) => node.classList.remove('is-active'))
      this.syncActiveDescendant()
      return
    }
    this.activeIndex = index
    this.optionNodes.forEach((node, nodeIndex) => {
      node.classList.toggle('is-active', nodeIndex === index)
    })
    this.syncActiveDescendant()
    if (scroll) this.optionNodes[index]?.scrollIntoView({ block: 'nearest' })
  }

  syncActiveDescendant() {
    if (this.activeIndex >= 0 && this.optionNodes[this.activeIndex]) {
      this.button.setAttribute('aria-activedescendant', this.optionNodes[this.activeIndex].id)
    } else {
      this.button.removeAttribute('aria-activedescendant')
    }
  }

  moveActive(delta) {
    if (this.options.length === 0) return
    let index = this.activeIndex
    for (let step = 0; step < this.options.length; step += 1) {
      index = (index + delta + this.options.length) % this.options.length
      if (!this.options[index].disabled) {
        this.setActive(index)
        return
      }
    }
  }

  selectOption(index) {
    const option = this.options[index]
    if (!option || option.disabled) return
    const changed = this.select.selectedIndex !== option.index
    this.select.selectedIndex = option.index
    this.refresh()
    this.closePanel({ restoreFocus: true })
    if (changed) this.select.dispatchEvent(new Event('change', { bubbles: true }))
  }

  selectActive() {
    if (this.activeIndex >= 0) this.selectOption(this.activeIndex)
  }

  typeaheadSearch(character) {
    if (!this.isOpen) this.openPanel()
    if (!this.isOpen) return
    this.typeahead += character.toLowerCase()
    if (this.typeaheadTimer) clearTimeout(this.typeaheadTimer)
    this.typeaheadTimer = setTimeout(() => {
      this.typeahead = ''
    }, 650)
    const count = this.options.length
    for (let step = 1; step <= count; step += 1) {
      const index = (Math.max(this.activeIndex, -1) + step) % count
      const option = this.options[index]
      if (!option.disabled && option.label.toLowerCase().startsWith(this.typeahead)) {
        this.setActive(index)
        return
      }
    }
  }

  handleKeydown(event) {
    const key = event.key
    if (key === 'ArrowDown') {
      event.preventDefault()
      if (!this.isOpen) this.openPanel()
      else this.moveActive(1)
      return
    }
    if (key === 'ArrowUp') {
      event.preventDefault()
      if (!this.isOpen) this.openPanel()
      else this.moveActive(-1)
      return
    }
    if (key === 'Home' && this.isOpen) {
      event.preventDefault()
      this.setActive(this.firstEnabledIndex())
      return
    }
    if (key === 'End' && this.isOpen) {
      event.preventDefault()
      this.setActive(this.lastEnabledIndex())
      return
    }
    if (key === 'Enter' || key === ' ') {
      event.preventDefault()
      if (!this.isOpen) this.openPanel()
      else this.selectActive()
      return
    }
    if (key === 'Escape' && this.isOpen) {
      event.preventDefault()
      event.stopPropagation()
      this.closePanel({ restoreFocus: true })
      return
    }
    if (key === 'Tab' && this.isOpen) {
      this.closePanel()
      return
    }
    if (key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      this.typeaheadSearch(key)
    }
  }

  positionPanel() {
    const rect = this.button.getBoundingClientRect()
    const viewportWidth = window.innerWidth
    const viewportHeight = window.innerHeight
    const width = Math.min(Math.max(rect.width, 190), viewportWidth - 16)
    const left = Math.max(8, Math.min(rect.left, viewportWidth - width - 8))
    const maxHeight = Math.min(260, Math.max(120, viewportHeight - 24))

    this.panel.style.width = `${Math.round(width)}px`
    this.panel.style.maxHeight = `${maxHeight}px`
    this.panel.style.left = `${Math.round(left)}px`
    this.panel.style.top = '0px'

    const panelHeight = Math.min(this.panel.scrollHeight + 2, maxHeight)
    let top = rect.bottom + 6
    if (top + panelHeight > viewportHeight - 8 && rect.top - panelHeight - 6 >= 8) {
      top = rect.top - panelHeight - 6
    }
    top = Math.max(8, Math.min(top, viewportHeight - panelHeight - 8))
    this.panel.style.top = `${Math.round(top)}px`
  }
}

export function enhanceSelects(root = document) {
  const enhanced = []
  for (const select of root.querySelectorAll('select')) {
    if (instances.has(select)) continue
    const instance = new CustomSelect(select)
    instances.set(select, instance)
    enhanced.push(instance)
  }
  return enhanced
}
