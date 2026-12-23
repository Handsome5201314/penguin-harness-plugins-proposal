# 协作项目。沿用公司电脑上已有的镜像（只用其中的 Python 和 Starlette），不另外下载。
FROM windcatcher-gpu:0.1.0
RUN rm -rf /opt/windcatcher /opt/brae
WORKDIR /opt/collab
ENV PYTHONPATH=/opt/collab PYTHONDONTWRITEBYTECODE=1 COLLAB_DATA=/data COLLAB_BACKUP=/backup COLLAB_PROJECTS=/projects
COPY app.py store.py share.py aiport.py admin.py ./
COPY static ./static
RUN COLLAB_DATA=/tmp/t COLLAB_PROJECTS=/tmp/t/p python3 -c "import app" && rm -rf /tmp/t
ENTRYPOINT []
CMD ["python3", "-m", "uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8792", "--no-access-log", "--no-server-header"]
