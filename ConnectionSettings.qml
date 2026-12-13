import QtQuick
import qs.Ui
import qs.Commons
import qs.Commons as Commons
import "Model.js" as Model

// Where the bridge finds the Roon Core: searching the network (the default)
// or a fixed address, for a Core on another subnet or behind a VPN.
Column {
  id: settings

  property var owner: null
  property var strings: null

  // Shows the address field before anything is saved.
  property bool editing: false
  readonly property bool manual: editing || (owner && owner.mode === "manual")
  property string error: ""

  spacing: Style.space(6)

  function t(key) { return strings ? strings.t(key) : key }

  // Saves go to the bridge one at a time; a choice made while one is out
  // waits in `queued` (the newest replaces an older one) and is decided again
  // when the save answers, so the user's last choice wins (#28).
  property var saving: null
  property var queued: null
  // The mode of the last confirmed save until the bridge reports a change,
  // or "unknown" after a save that got no clear answer (#33).
  property string savedMode: ""

  Connections {
    target: settings.owner
    function onModeChanged() { settings.savedMode = "" }
  }

  // A save the bridge never answers is given up, so later choices still go out.
  Timer {
    id: saveWatchdog
    interval: 10000
    onTriggered: if (settings.saving && settings.saving.xhr) settings.saving.xhr.abort()
  }

  function save(host, port, done) {
    var choice = { host: host, port: port, done: done, xhr: null }
    var action = Model.connectionAction(host ? "manual" : "auto", owner.mode, savedMode, saving !== null)
    if (action === "queue") settings.queued = choice
    else if (action === "send") send(choice)
  }

  function send(choice) {
    settings.saving = choice
    choice.xhr = owner.configure(choice.host, choice.port, function(ok, status) {
      saveWatchdog.stop()
      settings.saving = null
      settings.savedMode = Model.savedModeAfter(settings.savedMode, choice.host ? "manual" : "auto", status)
      if (choice.done) choice.done(ok)
      var next = settings.queued
      settings.queued = null
      if (next) settings.save(next.host, next.port, next.done)
    })
    if (settings.saving === choice) saveWatchdog.restart()
  }

  function apply() {
    var address = Model.parseAddress(field.text, 9330)
    if (!address) { settings.error = t("conn.invalid"); return }
    settings.error = ""
    // Keep the field open with what was typed until the bridge has saved it:
    // after a failure (shown by the widget) the user can simply try again (#28).
    // A newer choice waiting behind it decides for itself.
    save(address.host, address.port, function(ok) {
      if (ok && !settings.queued) settings.editing = false
    })
  }

  component Label: Text {
    textFormat: Text.PlainText
    color: settings.owner ? settings.owner.fg : Commons.Color.foreground
    font.family: settings.owner ? settings.owner.fontFamily : Style.font.family
    font.pixelSize: Style.font.bodySmall
    wrapMode: Text.Wrap
    width: settings.width
  }

  Label {
    font.pixelSize: Style.font.subtitle
    font.bold: true
    text: !owner ? "" : owner.paired ? settings.t("conn.title")
      : owner.connected ? settings.t("status.authorize")
      : settings.t("conn.title")
  }

  Label {
    color: owner ? owner.fgDim : Commons.Color.foreground
    text: {
      if (!owner) return ""
      if (owner.paired) return settings.t("conn.connected").arg(owner.coreName).arg(owner.coreHost)
      if (owner.connected) return settings.t("status.authorizeHint")
      if (owner.mode === "manual") return settings.t("conn.connecting").arg(Model.formatAddress(owner.configuredHost, owner.configuredPort))
      return settings.t("conn.searching")
    }
  }

  Row {
    spacing: Style.space(6)

    Button {
      text: settings.t("conn.auto")
      iconText: "\u{F0349}"
      fontSize: Style.font.bodySmall
      iconSize: Style.font.body
      foreground: settings.owner ? settings.owner.fg : Commons.Color.foreground
      bordered: true
      selected: !settings.manual
      onClicked: {
        settings.editing = false
        settings.error = ""
        settings.save("", 9330)
      }
    }
    Button {
      text: settings.t("conn.manual")
      iconText: "\u{F0A60}"
      fontSize: Style.font.bodySmall
      iconSize: Style.font.body
      foreground: settings.owner ? settings.owner.fg : Commons.Color.foreground
      bordered: true
      selected: settings.manual
      onClicked: {
        settings.editing = true
        field.text = Model.formatAddress(settings.owner.configuredHost, settings.owner.configuredPort)
        field.forceActiveFocus()
      }
    }
  }

  Row {
    visible: settings.manual
    spacing: Style.space(6)
    width: settings.width

    TextField {
      id: field
      width: parent.width - connectButton.width - parent.spacing
      foreground: settings.owner ? settings.owner.fg : Commons.Color.foreground
      font.pixelSize: Style.font.bodySmall
      placeholderText: settings.t("conn.placeholder")
      inputMethodHints: Qt.ImhNoAutoUppercase | Qt.ImhNoPredictiveText | Qt.ImhUrlCharactersOnly
      maximumLength: 260
      text: settings.owner ? Model.formatAddress(settings.owner.configuredHost, settings.owner.configuredPort) : ""
      onAccepted: settings.apply()
    }
    Button {
      id: connectButton
      anchors.verticalCenter: parent.verticalCenter
      text: settings.t("conn.apply")
      fontSize: Style.font.bodySmall
      foreground: settings.owner ? settings.owner.fg : Commons.Color.foreground
      bordered: true
      onClicked: settings.apply()
    }
  }

  Label {
    visible: settings.error !== ""
    color: Commons.Color.urgent
    font.pixelSize: Style.font.caption
    text: settings.error
  }

  Label {
    visible: !!owner && owner.mode === "auto" && !owner.connected && !settings.editing
    color: owner ? owner.fgDim : Commons.Color.foreground
    font.pixelSize: Style.font.caption
    text: settings.t("conn.searchHint")
  }
}
