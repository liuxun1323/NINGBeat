"""起音/轨位/类型联合预测的基线模型。

输入: (B, L, 163)  全混音 log-mel 80 + 通量 1 + 谐波 mel 80 + 谐波/打击通量 2（mel 域 HPSS，人声优先）
输出:
  onset (B, L)        sigmoid 起音概率
  lane  (B, L, 4)     sigmoid 轨位 multi-hot
  type  (B, L, 4)    类型 logits 0=tap 1=hold 2=flick 3=drag
"""
import torch
import torch.nn as nn


class ChartNet(nn.Module):
    def __init__(self, in_ch=163, hidden=128, n_lanes=4, n_types=4):
        super().__init__()
        self.stem = nn.Sequential(
            nn.Conv1d(in_ch, 32, kernel_size=3, padding=1),
            nn.BatchNorm1d(32), nn.ReLU(inplace=True),
            nn.Conv1d(32, 64, kernel_size=3, stride=2, padding=1),
            nn.BatchNorm1d(64), nn.ReLU(inplace=True),
            nn.Conv1d(64, hidden, kernel_size=3, padding=1),
            nn.BatchNorm1d(hidden), nn.ReLU(inplace=True),
        )
        self.gru = nn.GRU(hidden, hidden, num_layers=2, batch_first=True, bidirectional=True,
                          dropout=0.1)
        h = hidden * 2
        self.head_onset = nn.Conv1d(h, 1, kernel_size=1)
        self.head_lane = nn.Conv1d(h, n_lanes, kernel_size=1)
        self.head_type = nn.Conv1d(h, n_types, kernel_size=1)

    def forward(self, x):
        # x: (B, L, C)
        h = self.stem(x.transpose(1, 2))          # (B, hidden, L')
        h = h.transpose(1, 2)                      # (B, L', hidden)
        h, _ = self.gru(h)                         # (B, L', 2h)
        onset = torch.sigmoid(self.head_onset(h.transpose(1, 2)).squeeze(1))
        lane = torch.sigmoid(self.head_lane(h.transpose(1, 2)).transpose(1, 2))
        type_logits = self.head_type(h.transpose(1, 2)).transpose(1, 2)
        # 上采样回原帧长（stem stride=2）
        if onset.shape[1] != x.shape[1]:
            onset = torch.nn.functional.interpolate(onset.unsqueeze(1), size=x.shape[1],
                                                    mode="nearest").squeeze(1)
            lane = torch.nn.functional.interpolate(lane.transpose(1, 2), size=x.shape[1],
                                                  mode="nearest").transpose(1, 2)
            type_logits = torch.nn.functional.interpolate(type_logits.transpose(1, 2), size=x.shape[1],
                                                         mode="nearest").transpose(1, 2)
        return {"onset": onset, "lane": lane, "type": type_logits}
