"""VocalNet：人声起音 / 人声活跃检测（输入与 ChartNet 相同的 163 维特征）。

动机：ChartNet 的 onset 是在真实谱面上训练的，真实谱面含鼓点音，所以它不能回答
"这里是不是落了一个字"。VocalNet 的训练目标来自 demucs 分离出的人声干声，
只对"人声唱出一个音节"响应，对鼓、贝斯、合成器不响应。

输入: (B, L, 163)
输出:
  onset (B, L)  sigmoid 人声起音概率
  act   (B, L)  sigmoid 人声活跃概率
"""
import torch
import torch.nn as nn
import torch.nn.functional as F


class VocalNet(nn.Module):
    def __init__(self, in_ch=163, hidden=128):
        super().__init__()
        self.stem = nn.Sequential(
            nn.Conv1d(in_ch, 32, kernel_size=3, padding=1),
            nn.BatchNorm1d(32), nn.ReLU(inplace=True),
            nn.Conv1d(32, 64, kernel_size=3, stride=2, padding=1),
            nn.BatchNorm1d(64), nn.ReLU(inplace=True),
            nn.Conv1d(64, hidden, kernel_size=3, padding=1),
            nn.BatchNorm1d(hidden), nn.ReLU(inplace=True),
        )
        self.gru = nn.GRU(hidden, hidden, num_layers=2, batch_first=True, bidirectional=True, dropout=0.1)
        self.head_onset = nn.Conv1d(hidden * 2, 1, kernel_size=1)
        self.head_act = nn.Conv1d(hidden * 2, 1, kernel_size=1)

    def forward(self, x):
        h = self.stem(x.transpose(1, 2)).transpose(1, 2)
        h, _ = self.gru(h)
        onset = torch.sigmoid(self.head_onset(h.transpose(1, 2)).squeeze(1))
        act = torch.sigmoid(self.head_act(h.transpose(1, 2)).squeeze(1))
        if onset.shape[1] != x.shape[1]:
            onset = F.interpolate(onset.unsqueeze(1), size=x.shape[1], mode="linear", align_corners=False).squeeze(1)
            act = F.interpolate(act.unsqueeze(1), size=x.shape[1], mode="linear", align_corners=False).squeeze(1)
        return {"onset": onset, "act": act}
