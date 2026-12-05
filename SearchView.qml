import QtQuick
import qs.Ui
import qs.Commons
import qs.Commons as Commons
import "Model.js" as Model

// Library search: a query field, then Roon's own browse lists. Selecting a
// result drills down (artist → albums → tracks); albums and tracks end in
// Roon's action lists (Play Now, Add Next, Queue, Start Radio), which act on
// the zone shown in the card.
Column {
  id: view

  property var owner: null
  property var strings: null

  property var list: null        // { title, subtitle, level, count, hint }
  property var items: []
  property bool busy: false
  property string message: ""
  property bool messageIsError: false

  readonly property color fg: owner ? owner.fg : Commons.Color.foreground
  readonly property color fgDim: owner ? owner.fgDim : Commons.Color.foreground
  readonly property string fontFamily: owner ? owner.fontFamily : Style.font.family

  spacing: Style.space(8)

  function t(key) { return strings ? strings.t(key) : key }

  function focusField() { field.forceActiveFocus(); field.selectAll() }

  function request(payload, keepMessage) {
    if (!owner || busy) return
    busy = true
    if (!keepMessage) message = ""
    if (owner.zone) payload.zone = owner.zone.id
    owner.browse(payload, function(ok, result) {
      busy = false
      if (!ok) { showMessage(t("search.failed"), true); return }
      view.apply(result, payload.op === "more")
    })
  }

  function apply(result, append) {
    if (!result) return
    if (result.type === "list") {
      list = result.list
      items = append ? items.concat(result.items) : result.items
      if (!append) results.positionViewAtBeginning()
    } else if (result.type === "message") {
      showMessage(result.message, result.isError)
    } else if (result.type === "none" && list && list.hint === "action_list") {
      // An action ran (Play Now, Queue, …): step back out of the action list.
      showMessage(t("search.done"), false)
      request({ op: "back" }, true)
    }
  }

  function showMessage(text, isError) {
    message = text
    messageIsError = !!isError
  }

  function search() {
    var q = field.text.trim()
    if (q === "") return
    request({ op: "search", query: q })
  }

  function open(item) {
    if (!item || !item.itemKey || item.hint === "header") return
    request({ op: "open", itemKey: item.itemKey })
  }

  component Label: Text {
    textFormat: Text.PlainText
    color: view.fg
    font.family: view.fontFamily
    font.pixelSize: Style.font.bodySmall
    elide: Text.ElideRight
  }

  // Query.
  Row {
    width: view.width
    spacing: Style.space(6)

    Button {
      id: backButton
      anchors.verticalCenter: parent.verticalCenter
      visible: !!view.list && view.list.level > 0
      width: visible ? implicitWidth : 0
      iconText: Commons.I18n.rightToLeft ? "\u{F0142}" : "\u{F0141}"
      tooltipText: view.t("search.back")
      foreground: view.fg
      enabled: !view.busy
      onClicked: view.request({ op: "back" })
    }
    TextField {
      id: field
      width: parent.width - backButton.width - goButton.width - parent.spacing * (backButton.visible ? 2 : 1)
      foreground: view.fg
      font.pixelSize: Style.font.bodySmall
      placeholderText: view.t("search.placeholder")
      maximumLength: 200
      onAccepted: view.search()
    }
    Button {
      id: goButton
      anchors.verticalCenter: parent.verticalCenter
      iconText: "\u{F0349}"
      tooltipText: view.t("search.go")
      foreground: view.fg
      bordered: true
      enabled: !view.busy && field.text.trim() !== ""
      onClicked: view.search()
    }
  }

  // Where we are.
  Column {
    width: view.width
    spacing: Style.space(2)
    visible: !!view.list && view.list.level > 0

    Label {
      width: parent.width
      font.pixelSize: Style.font.body
      font.bold: true
      text: view.list ? view.list.title : ""
    }
    Label {
      width: parent.width
      color: view.fgDim
      font.pixelSize: Style.font.caption
      visible: text !== ""
      text: view.list ? view.list.subtitle : ""
    }
  }

  Label {
    width: view.width
    visible: view.busy || view.message !== "" || (!!view.list && view.items.length === 0)
    wrapMode: Text.Wrap
    color: view.messageIsError ? Commons.Color.urgent : view.fgDim
    font.pixelSize: Style.font.caption
    text: view.busy ? view.t("search.busy")
      : view.message !== "" ? view.message
      : view.t("search.empty")
  }

  // Results.
  ListView {
    id: results
    width: view.width
    height: Math.min(contentHeight, Style.space(380))
    clip: true
    boundsBehavior: Flickable.StopAtBounds
    spacing: Style.space(2)
    model: view.items
    interactive: contentHeight > height

    footer: Item {
      width: results.width
      height: more.visible ? more.implicitHeight + Style.space(6) : 0
      Button {
        id: more
        anchors.bottom: parent.bottom
        visible: !!view.list && view.items.length < view.list.count
        text: view.t("search.more")
        fontSize: Style.font.bodySmall
        foreground: view.fg
        bordered: true
        enabled: !view.busy
        onClicked: view.request({ op: "more", offset: view.items.length })
      }
    }

    delegate: BorderSurface {
      id: row
      required property var modelData
      readonly property bool header: modelData.hint === "header"
      readonly property bool clickable: !header && modelData.itemKey !== ""
      width: results.width
      height: rowContent.implicitHeight + Style.space(header ? 4 : 8)
      radius: Style.spacing.labelGap
      color: hover.hovered && clickable ? Style.selectedFillFor(view.fg, Commons.Color.accent) : "transparent"
      borderSpec: Border.none()

      HoverHandler { id: hover; cursorShape: row.clickable ? Qt.PointingHandCursor : Qt.ArrowCursor }
      TapHandler { enabled: row.clickable && !view.busy; onTapped: view.open(row.modelData) }

      Row {
        id: rowContent
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.verticalCenter: parent.verticalCenter
        anchors.leftMargin: Style.space(4)
        anchors.rightMargin: Style.space(4)
        spacing: Style.space(8)

        Item {
          id: thumb
          width: row.modelData.image ? Style.space(34) : 0
          height: Style.space(34)
          visible: width > 0
          anchors.verticalCenter: parent.verticalCenter
          SizedImage {
            anchors.fill: parent
            crop: true
            url: parent.visible && view.owner ? view.owner.bridge + "/image/" + row.modelData.image + "?s=96" : ""
          }
        }

        Column {
          width: parent.width - thumb.width - glyph.width - parent.spacing * (thumb.visible ? 2 : 1)
          anchors.verticalCenter: parent.verticalCenter
          spacing: Style.space(1)
          Label {
            width: parent.width
            font.bold: row.header
            color: row.header ? view.fgDim : view.fg
            font.pixelSize: row.header ? Style.font.caption : Style.font.bodySmall
            text: row.modelData.title
          }
          Label {
            width: parent.width
            visible: text !== ""
            color: view.fgDim
            font.pixelSize: Style.font.caption
            text: row.modelData.subtitle
          }
        }

        Text {
          id: glyph
          textFormat: Text.PlainText
          anchors.verticalCenter: parent.verticalCenter
          width: Style.space(16)
          horizontalAlignment: Text.AlignHCenter
          color: view.fgDim
          font.family: view.fontFamily
          font.pixelSize: Style.font.body
          text: row.modelData.hint === "action" ? "\u{F040A}"
            : row.modelData.hint === "action_list" ? "\u{F01D8}"
            : row.clickable ? (Commons.I18n.rightToLeft ? "\u{F0141}" : "\u{F0142}") : ""
        }
      }
    }
  }
}
