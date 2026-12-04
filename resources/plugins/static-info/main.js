
export default {
  apply(host) {
    host.ui.register('statusbar.items', {
      mount(el) {
        el.innerText = 'Example '
      }
    })
  },
}
