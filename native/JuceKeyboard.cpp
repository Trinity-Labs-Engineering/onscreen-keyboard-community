#include "JuceKeyboard.h"

#include <algorithm>

namespace artemis::osk {

namespace {
constexpr int kPadding = 6;
constexpr int kGap = 4;
constexpr int kRowHeight = 68;
constexpr int kGridColumns = 24;
constexpr int kCapsDoubleTapMs = 400;

int heightForRows(int rows) { return 2 * kPadding + rows * kRowHeight + (rows - 1) * kGap; }
}  // namespace

class JuceKeyboard::KeyButton : public juce::Button {
public:
  explicit KeyButton(const KeySpec& spec) : juce::Button(spec.label), active_(spec.active) {
    setButtonText(spec.label);
    setTitle(spec.label == "DEL" ? "Delete" : spec.label);
    setWantsKeyboardFocus(false);
    setMouseClickGrabsKeyboardFocus(false);
  }

  void paintButton(juce::Graphics& g, bool hover, bool down) override {
    const auto bounds = getLocalBounds().reduced(1).toFloat();
    const bool highlighted = down || active_;
    g.setColour(highlighted ? juce::Colour(0xff613c17) : hover ? juce::Colour(0xff333333)
                                                        : juce::Colour(0xff242424));
    g.fillRoundedRectangle(bounds, 5.0f);
    g.setColour(highlighted ? juce::Colour(0xffffb661) : juce::Colour(0xff555555));
    g.drawRoundedRectangle(bounds, 5.0f, 1.0f);
    g.setColour(highlighted ? juce::Colour(0xffffb661) : juce::Colour(0xffeeeeee));
    const float fontSize = getButtonText().length() > 2 ? 17.0f : 23.0f;
    g.setFont(juce::Font("Arial", fontSize, juce::Font::bold));
    g.drawFittedText(getButtonText(), getLocalBounds().reduced(3), juce::Justification::centred, 1);
  }

private:
  bool active_ = false;
};

JuceKeyboard::JuceKeyboard(juce::Component& host, juce::Component& contentRoot)
    : host_(host), contentRoot_(contentRoot) {
  setOpaque(true);
  setWantsKeyboardFocus(false);
  setVisible(false);
  juce::Desktop::getInstance().addFocusChangeListener(this);
  contentRoot_.addMouseListener(this, true);
}

JuceKeyboard::~JuceKeyboard() {
  contentRoot_.removeMouseListener(this);
  juce::Desktop::getInstance().removeFocusChangeListener(this);
}

void JuceKeyboard::globalFocusChanged(juce::Component* focused) {
  if (auto* editor = dynamic_cast<juce::TextEditor*>(focused);
      editor != nullptr && contentRoot_.isParentOf(editor)) {
    if (target() != editor || !isVisible()) showFor(*editor);
    return;
  }
  if (focused != nullptr && isParentOf(focused)) return;
  // JUCE can hand focus to the DocumentWindow while a Button's click is
  // dispatched. The key is still editing its TextEditor; restore that focus
  // after dispatch instead of closing the keyboard under the user's finger.
  if (target() != nullptr && juce::Time::currentTimeMillis() <= keyPressUntilMs_) {
    restoreTargetFocusSoon();
    return;
  }
  if (focused != nullptr || target() == nullptr) hide();
  // A null focus can also be a transient click. A press elsewhere in the
  // content root is handled by mouseDown below.
}

void JuceKeyboard::mouseDown(const juce::MouseEvent& event) {
  auto* editor = target();
  auto* pressed = event.eventComponent;
  if (editor == nullptr || pressed == nullptr) return;
  if (editor->isParentOf(pressed)) return;
  for (auto* ancestor = static_cast<juce::Component*>(editor);
       ancestor != nullptr && ancestor != &contentRoot_; ancestor = ancestor->getParentComponent())
    if (ancestor == pressed) return;
  hide();
}

void JuceKeyboard::restoreTargetFocusSoon() {
  juce::MessageManager::callAsync([self = juce::Component::SafePointer(this)] {
    if (self == nullptr || !self->isVisible()) return;
    if (auto* editor = self->target(); editor != nullptr && editor->isShowing() &&
                                          !editor->hasKeyboardFocus(false))
      editor->grabKeyboardFocus();
  });
}

void JuceKeyboard::showFor(juce::TextEditor& editor) {
  target_ = &editor;
  layer_ = editor.getComponentID() == "osk-numpad" ? Layer::numpad : Layer::alpha;
  shift_ = editor.getText().isEmpty();
  capsLock_ = false;
  rebuild();
  layoutIn(host_.getLocalBounds());
  setVisible(true);
  toFront(false);
}

void JuceKeyboard::hide() {
  auto* editor = target();
  target_ = nullptr;
  keyPressUntilMs_ = 0;
  setVisible(false);
  if (editor != nullptr && editor->hasKeyboardFocus(false)) editor->giveAwayKeyboardFocus();
}

void JuceKeyboard::layoutIn(juce::Rectangle<int> hostBounds) {
  if (rowLengths_.empty()) return;
  // At 2x display scaling the panel is only 360 logical pixels tall. Keep
  // the keyboard in half the window so upper search fields stay visible.
  const int height = std::min(hostBounds.getHeight() / 2, heightForRows(static_cast<int>(rowLengths_.size())));
  const auto top = juce::Rectangle<int>(0, 0, hostBounds.getWidth(), height);
  const auto bottom = top.withY(hostBounds.getHeight() - height);
  bool useTop = false;
  if (auto* editor = target()) {
    const auto field = host_.getLocalArea(editor, editor->getLocalBounds());
    useTop = field.getIntersection(bottom).getHeight() > field.getIntersection(top).getHeight();
  }
  setBounds(useTop ? top : bottom);
}

void JuceKeyboard::paint(juce::Graphics& g) {
  g.fillAll(juce::Colour(0xf50a0a0a));
  g.setColour(juce::Colour(0xff484848));
  g.fillRect(0, 0, getWidth(), 1);
}

void JuceKeyboard::resized() {
  if (rowLengths_.empty()) return;
  const int rows = static_cast<int>(rowLengths_.size());
  const int rowHeight = std::max(1, (getHeight() - 2 * kPadding - (rows - 1) * kGap) / rows);
  int keyIndex = 0;
  const float cell = static_cast<float>(getWidth() - 2 * kPadding - (kGridColumns - 1) * kGap) / kGridColumns;
  for (size_t row = 0; row < rowLengths_.size(); ++row) {
    int column = 0;
    for (int item = 0; item < rowLengths_[row]; ++item) {
      const int span = rowSpans_[static_cast<size_t>(keyIndex)];
      const int x = kPadding + juce::roundToInt(column * (cell + kGap));
      const int right = kPadding + juce::roundToInt((column + span) * (cell + kGap)) - kGap;
      keys_[keyIndex]->setBounds(x, kPadding + static_cast<int>(row) * (rowHeight + kGap),
                                 std::max(1, right - x), rowHeight);
      column += span;
      ++keyIndex;
    }
  }
}

std::vector<std::vector<JuceKeyboard::KeySpec>> JuceKeyboard::makeRows() const {
  using Row = std::vector<KeySpec>;
  auto text = [](juce::String value, int span = 2) { return KeySpec{value, value, span}; };
  auto action = [](juce::String label, Action kind, int span = 2, Layer next = Layer::alpha,
                   bool active = false) { return KeySpec{label, {}, span, kind, next, active}; };
  auto append = [&](Row& row, const juce::String& chars, bool letters = false) {
    for (const auto c : chars) {
      auto value = juce::String::charToString(c);
      if (letters && (shift_ || capsLock_)) value = value.toUpperCase();
      row.push_back(text(value));
    }
  };

  if (layer_ == Layer::numpad) {
    Row row{action("HIDE", Action::hide)};
    append(row, "1234567890");
    row.push_back(action("DEL", Action::backspace));
    return {row};
  }

  Row first{action("HIDE", Action::hide)};
  append(first, layer_ == Layer::symbol ? "!@#$%^&*()" : layer_ == Layer::number ? "1234567890" : "qwertyuiop",
         layer_ == Layer::alpha);
  first.push_back(action("DEL", Action::backspace));

  Row second{action("SHIFT", Action::shift, 3, Layer::alpha, shift_ || capsLock_)};
  if (layer_ == Layer::symbol) {
    append(second, "[]{}<>'|\"");
  } else if (layer_ == Layer::number) {
    append(second, juce::String::fromUTF8("-/:;()£&@"));
  } else {
    append(second, "asdfghjkl", true);
  }
  second.push_back(action("ENTER", Action::enter, 3));

  Row third;
  if (layer_ == Layer::alpha) {
    third.push_back(action("123", Action::layer, 2, Layer::number));
    append(third, "zxc", true);
    third.push_back(KeySpec{"SPACE", " ", 6});
    append(third, "vbnm", true);
    third.push_back(action(".?", Action::layer, 2, Layer::symbol));
  } else if (layer_ == Layer::symbol) {
    third.push_back(action("ABC", Action::layer));
    append(third, "?,.");
    third.push_back(KeySpec{"SPACE", " ", 6});
    append(third, "_=+-");
    third.push_back(action("123", Action::layer, 2, Layer::number));
  } else {
    third.push_back(action(".?", Action::layer, 2, Layer::symbol));
    append(third, "\\|~");
    third.push_back(KeySpec{"SPACE", " ", 6});
    third.push_back(action(juce::String::fromUTF8("←"), Action::left));
    third.push_back(action(juce::String::fromUTF8("↑"), Action::up));
    third.push_back(action(juce::String::fromUTF8("↓"), Action::down));
    third.push_back(action(juce::String::fromUTF8("→"), Action::right));
    third.push_back(action("ABC", Action::layer));
  }
  return {first, second, third};
}

void JuceKeyboard::rebuild() {
  keys_.clear();
  rowLengths_.clear();
  rowSpans_.clear();
  for (const auto& row : makeRows()) {
    rowLengths_.push_back(static_cast<int>(row.size()));
    for (const auto& spec : row) {
      auto* button = keys_.add(new KeyButton(spec));
      button->onClick = [this, spec] { press(spec); };
      rowSpans_.push_back(spec.span);
      addAndMakeVisible(button);
    }
  }
  resized();
  layoutIn(host_.getLocalBounds());
}

void JuceKeyboard::requestRebuild() {
  if (rebuildPending_) return;
  rebuildPending_ = true;
  juce::MessageManager::callAsync([self = juce::Component::SafePointer(this)] {
    if (self == nullptr) return;
    self->rebuildPending_ = false;
    self->rebuild();
  });
}

void JuceKeyboard::press(const KeySpec& key) {
  if (key.action == Action::hide) { hide(); return; }
  auto* editor = target();
  if (editor == nullptr) { hide(); return; }
  keyPressUntilMs_ = juce::Time::currentTimeMillis() + 300;

  if (key.action == Action::layer) {
    layer_ = key.nextLayer;
    shift_ = layer_ == Layer::alpha && editor->getText().isEmpty();
    capsLock_ = false;
    requestRebuild();
    restoreTargetFocusSoon();
    return;
  }
  if (key.action == Action::shift) {
    const auto now = juce::Time::currentTimeMillis();
    if (now - lastShiftMs_ < kCapsDoubleTapMs) {
      capsLock_ = true;
      shift_ = true;
    } else if (capsLock_) {
      capsLock_ = false;
      shift_ = false;
    } else {
      shift_ = !shift_;
    }
    lastShiftMs_ = now;
    requestRebuild();
    restoreTargetFocusSoon();
    return;
  }

  // Clicking a key must not hand focus to that Button. Restoring it here also
  // handles platforms that briefly clear focus at touch-down.
  if (!editor->hasKeyboardFocus(false)) editor->grabKeyboardFocus();
  if (key.action == Action::text) {
    editor->insertTextAtCaret(key.text);
    if (layer_ == Layer::alpha && !capsLock_) {
      shift_ = key.text == " ";
      requestRebuild();
    }
  } else if (key.action == Action::backspace) {
    editor->deleteBackwards(false);
  } else if (key.action == Action::enter) {
    editor->keyPressed(juce::KeyPress(juce::KeyPress::returnKey));
    hide();
  } else {
    if (key.action == Action::left) editor->moveCaretLeft(false, false);
    if (key.action == Action::right) editor->moveCaretRight(false, false);
    if (key.action == Action::up) editor->moveCaretUp(false);
    if (key.action == Action::down) editor->moveCaretDown(false);
  }
  if (key.action != Action::enter) restoreTargetFocusSoon();
}

}  // namespace artemis::osk
